-- SEO landing pages for destinations (/destinations/<slug>). Additive only: new nullable/default columns.
-- A page is public only once page_enabled = 1 (staff can preview it before that).
ALTER TABLE destinations ADD COLUMN page_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE destinations ADD COLUMN banner TEXT;
ALTER TABLE destinations ADD COLUMN h1 TEXT;
ALTER TABLE destinations ADD COLUMN tagline TEXT;
ALTER TABLE destinations ADD COLUMN seo_title TEXT;
ALTER TABLE destinations ADD COLUMN seo_description TEXT;
ALTER TABLE destinations ADD COLUMN intro TEXT;
ALTER TABLE destinations ADD COLUMN content TEXT;
ALTER TABLE destinations ADD COLUMN faqs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE destinations ADD COLUMN page_updated_at TEXT;
