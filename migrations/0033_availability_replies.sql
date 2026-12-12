-- Resort replies on WhatsApp to an availability check, recorded automatically from the WhatsApp webhook.
-- Additive only: a new table; nothing existing is changed.
CREATE TABLE availability_check_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id INTEGER NOT NULL REFERENCES availability_checks(id),
  wa_message_id TEXT NOT NULL UNIQUE,
  from_phone TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  media_key TEXT,
  media_type TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_avail_reply_check ON availability_check_replies(check_id, id);
