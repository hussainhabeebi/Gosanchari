-- Manual rollback for migration 0031 (PhonePe payment links). NOT in migrations/, never applied automatically.
-- Export first if any link data should be kept:  npx wrangler d1 export gosanchari --remote --output backup.sql
-- Online payments already added to bookings stay in the payments table (gateway = 'phonepe').
DROP TABLE IF EXISTS payment_link_receipts;
DROP TABLE IF EXISTS payment_link_attempts;
DROP TABLE IF EXISTS payment_links;
-- DELETE FROM d1_migrations WHERE name = '0031_payment_links.sql';
