-- One-time payment recovery tokens for admin-sent PayPal Live emails.
ALTER TYPE order_audit_action ADD VALUE IF NOT EXISTS 'PAYMENT_LINK_EMAIL_SENT';
ALTER TYPE order_audit_action ADD VALUE IF NOT EXISTS 'PAYMENT_LINK_EMAIL_FAILED';

CREATE TABLE IF NOT EXISTS payment_link_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  amount numeric NOT NULL,
  currency text NOT NULL DEFAULT 'MXN',
  provider text NOT NULL DEFAULT 'PAYPAL',
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  recipient_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_link_tokens_hash_idx
  ON payment_link_tokens (token_hash);
CREATE INDEX IF NOT EXISTS payment_link_tokens_order_idx
  ON payment_link_tokens (order_id);
