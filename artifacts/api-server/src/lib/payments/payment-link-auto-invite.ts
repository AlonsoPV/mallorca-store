import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import {
  db,
  paymentLinkInviteJobsTable,
  paymentNotificationSettingsTable,
  pool,
} from "@workspace/db";
import { logger } from "../logger.ts";
import { pgCode } from "../pg-code.ts";
import { resolveConfiguredPublicOrigin } from "./public-url.ts";
import { sendPaymentLinkEmail } from "./payment-link.ts";
import { PaymentGatewayError } from "./gateways/types.ts";

const SETTINGS_SQL = `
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
`;

let settingsReady = false;

async function ensureSettingsTables() {
  if (settingsReady) return;
  await pool.query(SETTINGS_SQL);
  settingsReady = true;
}

export type PaymentNotificationSettingsView = {
  autoInviteEnabled: boolean;
  autoInviteDelaySeconds: number;
  updatedAt: string | null;
};

export async function getPaymentNotificationSettings(): Promise<PaymentNotificationSettingsView> {
  await ensureSettingsTables();
  const [row] = await db.select().from(paymentNotificationSettingsTable).where(eq(paymentNotificationSettingsTable.id, 1));
  return {
    autoInviteEnabled: Boolean(row?.autoInviteEnabled),
    autoInviteDelaySeconds: Number(row?.autoInviteDelaySeconds ?? 120),
    updatedAt: row?.updatedAt?.toISOString() ?? null,
  };
}

export async function updatePaymentNotificationSettings(input: {
  autoInviteEnabled?: boolean;
  autoInviteDelaySeconds?: number;
  actorUserId?: string | null;
}): Promise<PaymentNotificationSettingsView> {
  await ensureSettingsTables();
  const current = await getPaymentNotificationSettings();
  const delay =
    input.autoInviteDelaySeconds != null
      ? Math.min(3600, Math.max(30, Math.floor(Number(input.autoInviteDelaySeconds))))
      : current.autoInviteDelaySeconds;
  await db
    .insert(paymentNotificationSettingsTable)
    .values({
      id: 1,
      autoInviteEnabled: input.autoInviteEnabled ?? current.autoInviteEnabled,
      autoInviteDelaySeconds: delay,
      updatedByUserId: input.actorUserId ?? null,
    })
    .onConflictDoUpdate({
      target: paymentNotificationSettingsTable.id,
      set: {
        autoInviteEnabled: input.autoInviteEnabled ?? current.autoInviteEnabled,
        autoInviteDelaySeconds: delay,
        updatedByUserId: input.actorUserId ?? null,
        updatedAt: new Date(),
      },
    });
  return getPaymentNotificationSettings();
}

/** Queue a single auto-invite for a newly created eligible order. Never sweeps history. */
export async function enqueuePaymentLinkAutoInvite(orderId: string): Promise<void> {
  try {
    await ensureSettingsTables();
    const settings = await getPaymentNotificationSettings();
    if (!settings.autoInviteEnabled) return;
    const nextAttemptAt = new Date(Date.now() + settings.autoInviteDelaySeconds * 1000);
    await db
      .insert(paymentLinkInviteJobsTable)
      .values({
        id: crypto.randomUUID(),
        orderId,
        status: "pending",
        nextAttemptAt,
      })
      .onConflictDoNothing({ target: paymentLinkInviteJobsTable.orderId });
  } catch (error) {
    logger.warn(
      { orderId, pgCode: pgCode(error) },
      "payment link auto-invite enqueue failed",
    );
  }
}

let inviteWorkerRunning = false;

export async function processPaymentLinkInviteJobs(): Promise<void> {
  if (inviteWorkerRunning) return;
  inviteWorkerRunning = true;
  try {
    await ensureSettingsTables();
    const settings = await getPaymentNotificationSettings();
    if (!settings.autoInviteEnabled) return;
    for (let i = 0; i < 5; i++) {
      const { rows } = await pool.query(
        `UPDATE payment_link_invite_jobs
         SET status = 'sending', attempts = attempts + 1
         WHERE id = (
           SELECT id FROM payment_link_invite_jobs
           WHERE status IN ('pending', 'sending')
             AND next_attempt_at <= now()
             AND attempts < 4
           ORDER BY created_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         RETURNING *`,
      );
      const job = rows[0];
      if (!job) break;
      try {
        const storefrontBase = resolveConfiguredPublicOrigin("STOREFRONT_PUBLIC_URL", process.env);
        await sendPaymentLinkEmail({
          orderId: job.order_id,
          storefrontBase,
          source: "auto_email",
        });
        await pool.query(
          `UPDATE payment_link_invite_jobs SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`,
          [job.id],
        );
      } catch (error) {
        const attempts = Number(job.attempts || 1);
        const code =
          error instanceof PaymentGatewayError
            ? error.code
            : error instanceof Error
              ? error.message.slice(0, 120)
              : "send_failed";
        const terminal =
          attempts >= 4 ||
          (error instanceof PaymentGatewayError &&
            ["PAID", "CANCELLED", "LIVE_NOT_READY", "REQUIRES_RECONCILIATION", "INVALID_AMOUNT", "REFUNDED"].includes(
              error.code,
            ));
        await pool.query(
          `UPDATE payment_link_invite_jobs
           SET status = $2, last_error = $3, next_attempt_at = now() + ($4 * interval '1 second')
           WHERE id = $1`,
          [job.id, terminal ? "failed" : "pending", code, Math.min(900, 30 * 2 ** attempts)],
        );
      }
    }
  } catch (error) {
    logger.warn({ pgCode: pgCode(error) }, "payment link invite worker failed");
  } finally {
    inviteWorkerRunning = false;
  }
}

export function startPaymentLinkInviteWorker(intervalMs = 60_000) {
  void processPaymentLinkInviteJobs();
  const timer = setInterval(() => void processPaymentLinkInviteJobs(), intervalMs);
  timer.unref();
  return timer;
}
