-- Outgoing WhatsApp messages and what Meta reported about each (accepted, sent, delivered, read, failed + reason).
-- Additive only: a new table; nothing existing is changed.
CREATE TABLE whatsapp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_phone TEXT NOT NULL,
  ref TEXT,
  template TEXT,
  wa_message_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_walog_msg ON whatsapp_log(wa_message_id);
CREATE INDEX idx_walog_ref ON whatsapp_log(ref, id);
CREATE INDEX idx_walog_created ON whatsapp_log(created_at);
