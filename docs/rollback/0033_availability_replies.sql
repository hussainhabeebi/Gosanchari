-- Rollback for 0033_availability_replies.sql (drops only the new table).
DROP INDEX IF EXISTS idx_avail_reply_check;
DROP TABLE IF EXISTS availability_check_replies;
