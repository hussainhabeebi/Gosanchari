-- Resort name privacy: guests and non-admin staff see a public alias instead of the real property name,
-- so customers can't look the resort up and book direct. Only admins see the real name.
ALTER TABLE properties ADD COLUMN public_name TEXT;
ALTER TABLE properties ADD COLUMN public_slug TEXT;
-- Extra words to hide alongside the name (short brand name, website, Instagram handle…), one per line.
ALTER TABLE properties ADD COLUMN hide_terms TEXT NOT NULL DEFAULT '';

UPDATE properties SET
  public_name = trim(destination) || ' ' || upper(substr(COALESCE(stay_type, type), 1, 1)) || substr(COALESCE(stay_type, type), 2) || ' GS-' || printf('%03d', id),
  public_slug = trim(lower(replace(replace(replace(trim(destination), ' ', '-'), '''', ''), ',', '')), '-') || '-' || lower(replace(COALESCE(stay_type, type), ' ', '-')) || '-gs' || id
WHERE public_name IS NULL OR public_slug IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_properties_public_slug ON properties(public_slug);
