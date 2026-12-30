-- Rollback for migrations/0040_destination_pages.sql (needs SQLite 3.35+, as D1 has).
ALTER TABLE destinations DROP COLUMN page_updated_at;
ALTER TABLE destinations DROP COLUMN faqs;
ALTER TABLE destinations DROP COLUMN content;
ALTER TABLE destinations DROP COLUMN intro;
ALTER TABLE destinations DROP COLUMN seo_description;
ALTER TABLE destinations DROP COLUMN seo_title;
ALTER TABLE destinations DROP COLUMN tagline;
ALTER TABLE destinations DROP COLUMN h1;
ALTER TABLE destinations DROP COLUMN banner;
ALTER TABLE destinations DROP COLUMN page_enabled;
