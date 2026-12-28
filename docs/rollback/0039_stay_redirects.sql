-- Rollback for migrations/0039_stay_redirects.sql
DROP INDEX IF EXISTS idx_stay_redirects_property;
DROP TABLE IF EXISTS stay_redirects;
