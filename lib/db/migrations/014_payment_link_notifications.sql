-- Payment link ciphertext reuse, notification log, and auto-invite settings.
ALTER TYPE order_audit_action ADD VALUE IF NOT EXISTS 'PAYMENT_LINK_COPIED';

ALTER TABLE payment_link_tokens
  ADD COLUMN IF NOT EXISTS token_ciphertext text;

CREATE TABLE IF NOT EXISTS payment_link_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type text NOT NULL,
  recipient text,
  status text NOT NULL,
  provider_message_id text,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  template_id text NOT NULL DEFAULT 'payment_link_invite',
  template_version text NOT NULL DEFAULT '1',
  token_id bigint REFERENCES payment_link_tokens(id) ON DELETE SET NULL,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_link_notifications_order_idx
  ON payment_link_notifications (order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_notification_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  auto_invite_enabled boolean NOT NULL DEFAULT false,
  auto_invite_delay_seconds integer NOT NULL DEFAULT 120,
  updated_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO payment_notification_settings (id, auto_invite_enabled, auto_invite_delay_seconds)
VALUES (1, false, 120)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS payment_link_invite_jobs (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_link_invite_jobs_order_unique
  ON payment_link_invite_jobs (order_id);
