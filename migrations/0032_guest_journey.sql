-- Guest journey automation and resort availability checks.
-- 1. Availability checks staff send to a resort (WhatsApp + email), with the resort's answer recorded afterwards.
CREATE TABLE availability_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  property_id INTEGER NOT NULL REFERENCES properties(id),
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  adults INTEGER NOT NULL DEFAULT 2,
  children INTEGER NOT NULL DEFAULT 0,
  kids_ages TEXT NOT NULL DEFAULT '',
  rooms TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  sent_to TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','available','not_available','partial')),
  resort_reply TEXT NOT NULL DEFAULT '',
  requested_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_avail_check_user ON availability_checks(requested_by, created_at);
CREATE INDEX idx_avail_check_created ON availability_checks(created_at);

-- 2. Public link (token) for the approved "Booking Confirmed" voucher sent to the guest on WhatsApp.
--    kind = 'booking' (booking_vouchers.id) or 'quote' (quotation_confirmation_requests.id).
CREATE TABLE guest_voucher_links (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('booking','quote')),
  ref_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (kind, ref_id)
);

-- 3. One row per automatic guest message, so each one goes out once (check-in morning, evening stay check, review request).
CREATE TABLE guest_journey_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('booking','quote')),
  source_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (kind, source, source_id)
);

-- 4. Google (or other) review link for each property, sent to guests after check-out.
ALTER TABLE properties ADD COLUMN review_link TEXT;
