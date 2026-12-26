-- Rollback for migrations/0038_meta_attribution.sql (drops only the two added columns; SQLite 3.35+ / D1).
ALTER TABLE lead_attribution DROP COLUMN fbc;
ALTER TABLE lead_attribution DROP COLUMN fbp;
