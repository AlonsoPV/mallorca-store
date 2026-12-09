import { pool } from "@workspace/db";
import { logger } from "./logger";
import { pgCode } from "./pg-code";

export { isMissingCartAccessTokenError } from "./pg-code";

/**
 * Idempotent production safety net for additive migrations that must exist
 * before the API can serve carts / payment-link features.
 *
 * Replit/autoscale deploys do not always run `drizzle-kit push` or manual SQL.
 */
const CRITICAL_SQL = [
  {
    id: "011_cart_access_token",
    statements: [
      `ALTER TABLE carts ADD COLUMN IF NOT EXISTS access_token text`,
      `UPDATE carts
       SET access_token = md5(random()::text || id::text) || md5(clock_timestamp()::text || random()::text)
       WHERE access_token IS NULL OR btrim(access_token) = ''`,
    ],
  },
  {
    id: "012_payment_environment_tracking",
    statements: [
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS environment text`,
      `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_payments_environment_check'
  ) THEN
    ALTER TABLE order_payments
      ADD CONSTRAINT order_payments_environment_check
      CHECK (environment IS NULL OR environment IN ('sandbox', 'live'));
  END IF;
END $$`,
    ],
  },
  {
    id: "015_inventory_commit_jobs",
    statements: [
      `CREATE TABLE IF NOT EXISTS inventory_commit_jobs (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  first_attempt_at timestamptz,
  completed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS inventory_commit_jobs_order_unique ON inventory_commit_jobs (order_id)`,
      `CREATE INDEX IF NOT EXISTS inventory_commit_jobs_due_idx ON inventory_commit_jobs (status, next_attempt_at)`,
    ],
  },
  {
    id: "016_order_payment_receivable",
    statements: [
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS gross_amount numeric`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS paypal_fee numeric`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS net_amount numeric`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS fee_currency text`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS receivable_breakdown jsonb`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS receivable_synced_at timestamptz`,
      `ALTER TABLE order_payments ADD COLUMN IF NOT EXISTS receivable_source text`,
      `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_payments_receivable_source_check'
  ) THEN
    ALTER TABLE order_payments
      ADD CONSTRAINT order_payments_receivable_source_check
      CHECK (receivable_source IS NULL OR receivable_source IN ('settle', 'admin_sync'));
  END IF;
END $$`,
    ],
  },
] as const;

let ensurePromise: Promise<void> | null = null;

export async function ensureCriticalSchema(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = runEnsure().catch((error) => {
      ensurePromise = null;
      throw error;
    });
  }
  return ensurePromise;
}

async function runEnsure(): Promise<void> {
  for (const migration of CRITICAL_SQL) {
    for (const statement of migration.statements) {
      try {
        await pool.query(statement);
      } catch (error) {
        // Missing base table during brand-new bootstrap — let normal routes fail clearly.
        if (pgCode(error) === "42P01") {
          logger.warn(
            { migration: migration.id, pgCode: "42P01" },
            "critical schema ensure skipped missing relation",
          );
          continue;
        }
        logger.error(
          {
            migration: migration.id,
            pgCode: pgCode(error),
            message: error instanceof Error ? error.message.slice(0, 200) : undefined,
          },
          "critical schema ensure failed",
        );
        throw error;
      }
    }
    logger.info({ migration: migration.id }, "critical schema ensured");
  }
}
