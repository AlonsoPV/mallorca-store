-- Persist PayPal seller_receivable_breakdown (gross / fee / net) without changing amount_paid semantics.
ALTER TABLE order_payments
  ADD COLUMN IF NOT EXISTS gross_amount numeric,
  ADD COLUMN IF NOT EXISTS paypal_fee numeric,
  ADD COLUMN IF NOT EXISTS net_amount numeric,
  ADD COLUMN IF NOT EXISTS fee_currency text,
  ADD COLUMN IF NOT EXISTS receivable_breakdown jsonb,
  ADD COLUMN IF NOT EXISTS receivable_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS receivable_source text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_payments_receivable_source_check'
  ) THEN
    ALTER TABLE order_payments
      ADD CONSTRAINT order_payments_receivable_source_check
      CHECK (receivable_source IS NULL OR receivable_source IN ('settle', 'admin_sync'));
  END IF;
END $$;
