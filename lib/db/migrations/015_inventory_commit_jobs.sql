-- Durable recovery for PayPal/gateway captures that marked orders paid before inventory commit succeeded.
CREATE TABLE IF NOT EXISTS inventory_commit_jobs (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  first_attempt_at timestamptz,
  completed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_commit_jobs_order_unique
  ON inventory_commit_jobs (order_id);

CREATE INDEX IF NOT EXISTS inventory_commit_jobs_due_idx
  ON inventory_commit_jobs (status, next_attempt_at);

-- Strengthen capture idempotency across webhook/return events when a capture id exists.
CREATE UNIQUE INDEX IF NOT EXISTS order_payments_provider_payment_unique
  ON order_payments (provider, provider_payment_id)
  WHERE provider IS NOT NULL
    AND provider_payment_id IS NOT NULL
    AND btrim(provider_payment_id) <> '';
