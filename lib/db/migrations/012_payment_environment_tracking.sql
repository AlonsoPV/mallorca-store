-- Phase 3: Track gateway environment ("sandbox" vs "live") per order payment attempt.
-- Additive & non-destructive: historical rows stay NULL and are inferred safely from payment_link_url.

ALTER TABLE order_payments
  ADD COLUMN IF NOT EXISTS environment text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'order_payments_environment_check'
  ) THEN
    ALTER TABLE order_payments
      ADD CONSTRAINT order_payments_environment_check
      CHECK (environment IS NULL OR environment IN ('sandbox', 'live'));
  END IF;
END $$;
