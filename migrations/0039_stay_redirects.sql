-- Old stay web addresses that should move permanently (301) to a property's current page: a previous public URL
-- (recorded automatically when the alias URL changes) or an old link the admin adds by hand (e.g. a resort that was
-- deleted and added again under another name). Additive only.
CREATE TABLE IF NOT EXISTS stay_redirects (
  old_slug TEXT PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_stay_redirects_property ON stay_redirects(property_id);
