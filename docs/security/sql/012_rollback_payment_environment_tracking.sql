-- Rollback for 012_payment_environment_tracking.sql (Ops / staging only; not for prod without backup).
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_environment_check;
ALTER TABLE order_payments DROP COLUMN IF EXISTS environment;
