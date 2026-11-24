-- PhonePe payment links. Staff create a link for a booking reference and an amount; the guest opens
-- /pay/<token> and pays through PhonePe Standard Checkout. Each "Pay" press is one PhonePe order (an attempt).
-- A payment counts only after the server confirms it with PhonePe's Order Status API.
-- mode = 'sandbox' (PhonePe Test Mode, no real money) or 'production' (live). Taken from PHONEPE_ENV when the link
-- is created. Test rows never touch bookings or the payments table, and can only be paid in the same mode.
-- Additive only: no existing table or row is changed.
CREATE TABLE payment_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,                       -- the secret part of https://…/pay/<token>
  booking_ref TEXT NOT NULL,                        -- booking code (BK-…), confirmation request (VC-…) or as typed
  booking_id INTEGER REFERENCES bookings(id),       -- set when the reference is a booking record
  confirmation_request_id INTEGER REFERENCES quotation_confirmation_requests(id),
  guest_name TEXT NOT NULL,
  guest_phone TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),       -- rupees
  note TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('sandbox','production')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','paid','expired','cancelled')),
  expires_at TEXT NOT NULL,
  paid_at TEXT,
  paid_amount INTEGER,                              -- rupees confirmed by PhonePe
  phonepe_transaction_id TEXT,
  payment_mode TEXT,
  payment_id INTEGER REFERENCES payments(id),       -- the row added to the booking's payments (booking records only)
  created_by INTEGER REFERENCES users(id),
  cancelled_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_paylink_status ON payment_links(mode, status, created_at);
CREATE INDEX idx_paylink_staff ON payment_links(created_by, created_at);
CREATE INDEX idx_paylink_ref ON payment_links(booking_ref);
CREATE INDEX idx_paylink_booking ON payment_links(booking_id);

CREATE TABLE payment_link_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES payment_links(id),
  merchant_order_id TEXT NOT NULL UNIQUE,           -- our id for the PhonePe order (one per attempt)
  mode TEXT NOT NULL CHECK (mode IN ('sandbox','production')),
  phonepe_order_id TEXT,
  redirect_url TEXT,
  order_expires_at TEXT,
  state TEXT NOT NULL DEFAULT 'CREATED' CHECK (state IN ('CREATED','PENDING','COMPLETED','FAILED','EXPIRED','MISMATCH')),
  transaction_id TEXT,
  payment_mode TEXT,
  error_code TEXT,
  recorded INTEGER NOT NULL DEFAULT 0,              -- 1 once a COMPLETED attempt has been counted (exactly once)
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_payattempt_link ON payment_link_attempts(link_id, id);
CREATE INDEX idx_payattempt_state ON payment_link_attempts(mode, state, created_at);

-- Every confirmed online payment, once per PhonePe order (the UNIQUE merchant_order_id stops double counting).
CREATE TABLE payment_link_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES payment_links(id),
  attempt_id INTEGER NOT NULL REFERENCES payment_link_attempts(id),
  merchant_order_id TEXT NOT NULL UNIQUE,
  booking_ref TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('sandbox','production')),
  amount INTEGER NOT NULL,                          -- rupees
  transaction_id TEXT,
  payment_mode TEXT,
  paid_at TEXT NOT NULL,
  booking_applied INTEGER NOT NULL DEFAULT 0,       -- 1 once added to the booking record's amount paid
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_payreceipt_ref ON payment_link_receipts(booking_ref, mode);
CREATE INDEX idx_payreceipt_paid ON payment_link_receipts(paid_at);
