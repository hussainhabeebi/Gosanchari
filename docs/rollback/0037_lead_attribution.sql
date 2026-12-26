-- Rollback for migrations/0037_lead_attribution.sql (drops only the two new tables).
DROP TABLE IF EXISTS ga_conversions;
DROP TABLE IF EXISTS lead_attribution;
