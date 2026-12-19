-- B2B partner portal: travel agents log in at /b2b and browse the properties an admin gives them,
-- for a monthly subscription (default ₹2,000) that staff record when it is paid offline.
-- Partners are a separate table with their own sessions, so a partner login can never reach
-- staff or guest pages.

CREATE TABLE b2b_agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  city TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  -- pending = signed up, waiting for admin approval; active = may log in; suspended = blocked by an admin.
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  -- 1 = every live property; 0 = only the properties listed in b2b_agent_properties.
  all_properties INTEGER NOT NULL DEFAULT 1,
  -- Which prices the partner sees: none, guest (website) rates, agent (staff) rates, or net (B2B contract) rates.
  rate_tier TEXT NOT NULL DEFAULT 'staff' CHECK (rate_tier IN ('none','guest','staff','net')),
  show_contacts INTEGER NOT NULL DEFAULT 0,
  monthly_fee INTEGER NOT NULL DEFAULT 2000,
  -- Last day (IST, inclusive) the subscription is paid for. NULL = never paid.
  paid_until TEXT,
  admin_notes TEXT NOT NULL DEFAULT '',
  session_version INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_b2b_agents_status ON b2b_agents(status, paid_until);

CREATE TABLE b2b_agent_properties (
  agent_id INTEGER NOT NULL REFERENCES b2b_agents(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, property_id)
);

CREATE TABLE b2b_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES b2b_agents(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  months INTEGER NOT NULL,
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  -- paid_until before this payment, so the latest payment can be undone exactly.
  prev_paid_until TEXT,
  method TEXT NOT NULL DEFAULT 'upi',
  reference TEXT NOT NULL DEFAULT '',
  paid_on TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_b2b_payments_agent ON b2b_payments(agent_id, id);
