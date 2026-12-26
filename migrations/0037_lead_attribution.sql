-- Where each enquiry / accepted quote came from (website form, property page, blog post, Package Builder, chat),
-- and, only when the guest accepted analytics cookies, their GA4 client/session id so a confirmed booking can be
-- reported to GA4 as a purchase. New tables only; nothing existing is changed.
CREATE TABLE lead_attribution (
  kind TEXT NOT NULL CHECK (kind IN ('enquiry','quote')),
  ref_id INTEGER NOT NULL,
  channel TEXT,
  landing_path TEXT,
  ga_client_id TEXT,
  ga_session_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (kind, ref_id)
);

-- One row per confirmed booking reported to GA4, so a booking is never counted twice.
CREATE TABLE ga_conversions (
  key TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  transaction_id TEXT,
  value INTEGER,
  channel TEXT,
  http_status INTEGER,
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
