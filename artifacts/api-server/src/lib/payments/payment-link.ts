import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  branchesTable,
  db,
  orderPaymentsTable,
  ordersTable,
  paymentLinkNotificationsTable,
  paymentLinkTokensTable,
  pool,
} from "@workspace/db";
import { sendReceiptEmail } from "../../../order-email-transport.mjs";
import { writeOrderAudit } from "../order-audit.ts";
import { loadStoredMailboxes, mailboxSendConfig } from "../mailboxes.ts";
import { logger } from "../logger.ts";
import { pgCode } from "../pg-code.ts";
import {
  classifyPaymentLinkGatewayStatus,
  decidePaymentLinkEligibility,
  paymentLinkEligibilityMessage,
  type PaymentLinkEligibility,
  type PaymentLinkEligibilityCode,
  type PaymentLinkGatewayStatus,
} from "./payment-link-eligibility.ts";
import {
  buildPaymentLinkEmail,
  PAYMENT_LINK_PREVIEW_PATH,
  PAYMENT_LINK_TEMPLATE_ID,
  PAYMENT_LINK_TEMPLATE_VERSION,
} from "./payment-link-email.ts";
import type { GatewayConfigInspection } from "./credentials-env.ts";
import { inspectGatewayConfiguration } from "./resolve.ts";
import {
  detectPaymentEnvironment,
  getPaymentGateway,
  reconcileGatewayPayment,
  startGatewayCheckout,
} from "./gateways/session.ts";
import { amountsMatch } from "./gateways/http.ts";
import { PaymentGatewayError } from "./gateways/types.ts";
import { encryptSecret, decryptSecret } from "./secrets.ts";
import { isSandboxPayPalUrl } from "./sandbox-lock.ts";

export const PAYMENT_LINK_TTL_MS = 48 * 60 * 60 * 1000;
export const PAYMENT_LINK_SEND_COOLDOWN_MS = 30_000;

const TOKENS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS payment_link_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  token_ciphertext text,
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
ALTER TABLE payment_link_tokens ADD COLUMN IF NOT EXISTS token_ciphertext text;
CREATE UNIQUE INDEX IF NOT EXISTS payment_link_tokens_hash_idx ON payment_link_tokens (token_hash);
CREATE INDEX IF NOT EXISTS payment_link_tokens_order_idx ON payment_link_tokens (order_id);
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
`;

type PaymentLinkMailer = (
  payload: { from?: string; to: string | string[]; replyTo?: string; subject: string; html: string; text: string },
  jobId: string,
) => Promise<string>;

let paymentLinkMailer: PaymentLinkMailer | null = null;
let tokensTableReady = false;

export function setPaymentLinkMailer(mailer: PaymentLinkMailer | null): void {
  paymentLinkMailer = mailer;
}

export function hashPaymentLinkToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generatePaymentLinkToken(): string {
  return randomBytes(24).toString("hex");
}

export function paymentRecoveryUrl(storefrontBase: string, token: string): string {
  return `${storefrontBase.replace(/\/$/, "")}/pagar/${token}`;
}

export function normalizePaymentLinkRecipient(value: string | null | undefined): string | null {
  const email = String(value || "").trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export async function ensurePaymentLinkTokensTable(): Promise<void> {
  if (tokensTableReady) return;
  for (const value of [
    "PAYMENT_LINK_EMAIL_SENT",
    "PAYMENT_LINK_EMAIL_FAILED",
    "PAYMENT_LINK_COPIED",
  ]) {
    try {
      await pool.query(`ALTER TYPE order_audit_action ADD VALUE IF NOT EXISTS '${value}'`);
    } catch (error) {
      if (pgCode(error) !== "42710") throw error;
    }
  }
  await pool.query(TOKENS_TABLE_SQL);
  tokensTableReady = true;
}

function httpStatusForCode(code: PaymentLinkEligibilityCode): number {
  if (code === "live_not_ready") return 503;
  if (code === "eligible") return 200;
  return 409;
}

export function paymentLinkHttpStatus(code: PaymentLinkEligibilityCode): number {
  return httpStatusForCode(code);
}

type LoadedOrder = {
  order: typeof ordersTable.$inferSelect;
  payment: typeof orderPaymentsTable.$inferSelect | undefined;
  branchName: string | null;
  branchPhone: string | null;
};

async function loadOrderBundle(orderId: string): Promise<LoadedOrder | null> {
  const [row] = await db
    .select({
      order: ordersTable,
      branchName: branchesTable.name,
      branchPhone: branchesTable.phone,
    })
    .from(ordersTable)
    .leftJoin(branchesTable, eq(ordersTable.branchId, branchesTable.id))
    .where(eq(ordersTable.id, orderId));
  if (!row) return null;
  const [payment] = await db
    .select()
    .from(orderPaymentsTable)
    .where(eq(orderPaymentsTable.orderId, orderId))
    .orderBy(desc(orderPaymentsTable.id))
    .limit(1);
  return {
    order: row.order,
    payment,
    branchName: row.branchName ?? null,
    branchPhone: row.branchPhone ?? null,
  };
}

function isSandboxPayment(input: {
  environment?: string | null;
  paymentLinkUrl?: string | null;
}): boolean {
  return (
    detectPaymentEnvironment({
      environment: input.environment ?? null,
      paymentLinkUrl: input.paymentLinkUrl ?? null,
    }) === "sandbox" || isSandboxPayPalUrl(input.paymentLinkUrl)
  );
}

async function paypalInspection() {
  const inspection = await inspectGatewayConfiguration("PAYPAL");
  if (!inspection) {
    throw new PaymentGatewayError(
      "LIVE_NOT_READY",
      paymentLinkEligibilityMessage("live_not_ready"),
      503,
    );
  }
  return inspection;
}

async function classifyLiveGateway(bundle: LoadedOrder): Promise<PaymentLinkGatewayStatus> {
  const sandbox = isSandboxPayment({
    environment: bundle.payment?.environment,
    paymentLinkUrl: bundle.order.paymentLinkUrl,
  });
  // Sandbox no se consulta en Live: recovery nuevo va por /pagar, no por el checkout sandbox.
  if (sandbox) return "none";
  const checkoutId = bundle.payment?.providerCheckoutId?.trim();
  if (!checkoutId) return "none";
  const unpaidLike =
    bundle.order.paymentStatus === "unpaid" ||
    bundle.order.paymentStatus === "processing" ||
    bundle.order.paymentStatus === "failed";
  const zeroPaid = !(Number(bundle.order.amountPaid || 0) > 0);
  try {
    const inspection = await inspectGatewayConfiguration("PAYPAL");
    if (!inspection?.productionLiveReady) return "none";
    const credentials = inspection.credentials;
    const settled = await reconcileGatewayPayment({
      orderId: bundle.order.id,
      credentials,
      forceProvider: "PAYPAL",
    });
    if (settled.paymentStatus === "paid") {
      return classifyPaymentLinkGatewayStatus({ reconciledPaid: true });
    }
    const current = await getPaymentGateway("PAYPAL").fetchPayment(credentials, checkoutId);
    return classifyPaymentLinkGatewayStatus({ payment: current });
  } catch (error) {
    // Checkout huérfano / sandbox leído con credenciales Live: permitir recovery nuevo.
    if (
      unpaidLike &&
      zeroPaid &&
      error instanceof PaymentGatewayError &&
      (error.code === "PAYMENT_PROVIDER_REJECTED" || error.status === 404)
    ) {
      return "none";
    }
    if (error instanceof PaymentGatewayError) {
      return classifyPaymentLinkGatewayStatus({ fetchErrorCode: error.code });
    }
    return classifyPaymentLinkGatewayStatus({ fetchErrorCode: "UNKNOWN" });
  }
}

async function evaluateEligibility(bundle: LoadedOrder): Promise<{
  eligibility: PaymentLinkEligibility;
  inspection: GatewayConfigInspection;
  gatewayStatus: PaymentLinkGatewayStatus;
}> {
  const inspection = await paypalInspection();
  const gatewayStatus = await classifyLiveGateway(bundle);
  const eligibility = decidePaymentLinkEligibility({
    status: bundle.order.status,
    paymentStatus: bundle.order.paymentStatus,
    total: Number(bundle.order.total),
    snapshotAmount: bundle.payment?.amount ?? null,
    productionLiveReady: inspection.productionLiveReady,
    paymentEnvironment: bundle.payment?.environment ?? null,
    paymentLinkUrl: bundle.order.paymentLinkUrl,
    gatewayStatus,
  });
  return { eligibility, inspection, gatewayStatus };
}

function customerFirstName(name: string | null | undefined): string | null {
  const first = String(name || "").trim().split(/\s+/)[0];
  return first || null;
}

async function recordNotification(input: {
  orderId: string;
  type: "manual_email" | "auto_email" | "copied";
  recipient?: string | null;
  status: "accepted" | "failed";
  providerMessageId?: string | null;
  actorUserId?: string | null;
  tokenId?: number | null;
  errorCode?: string | null;
}): Promise<void> {
  try {
    await db.insert(paymentLinkNotificationsTable).values({
      orderId: input.orderId,
      type: input.type,
      recipient: input.recipient ?? null,
      status: input.status,
      providerMessageId: input.providerMessageId ?? null,
      actorUserId: input.actorUserId ?? null,
      templateId: PAYMENT_LINK_TEMPLATE_ID,
      templateVersion: PAYMENT_LINK_TEMPLATE_VERSION,
      tokenId: input.tokenId ?? null,
      errorCode: input.errorCode ?? null,
    });
  } catch (error) {
    logger.warn(
      { orderId: input.orderId, pgCode: pgCode(error) },
      "payment link notification persist failed",
    );
  }
}

async function loadLastEmailNotification(orderId: string) {
  const rows = await db
    .select()
    .from(paymentLinkNotificationsTable)
    .where(eq(paymentLinkNotificationsTable.orderId, orderId))
    .orderBy(desc(paymentLinkNotificationsTable.createdAt))
    .limit(20);
  const last = rows.find((item) => item.type === "manual_email" || item.type === "auto_email");
  if (!last) return null;
  return {
    at: last.createdAt.toISOString(),
    status: last.status,
    recipient: last.recipient,
    type: last.type,
  };
}

async function loadHistory(orderId: string) {
  const notifications = await db
    .select()
    .from(paymentLinkNotificationsTable)
    .where(eq(paymentLinkNotificationsTable.orderId, orderId))
    .orderBy(desc(paymentLinkNotificationsTable.createdAt))
    .limit(12);
  if (notifications.length) {
    return notifications.map((row) => ({
      tokenId: row.tokenId ?? 0,
      createdAt: row.createdAt.toISOString(),
      recipientEmail: row.recipient,
      result: row.status === "accepted" ? ("sent" as const) : ("failed" as const),
      type: row.type,
    }));
  }
  const rows = await db
    .select()
    .from(paymentLinkTokensTable)
    .where(eq(paymentLinkTokensTable.orderId, orderId))
    .orderBy(desc(paymentLinkTokensTable.createdAt))
    .limit(12);
  return rows.map((row) => ({
    tokenId: row.id,
    createdAt: row.createdAt.toISOString(),
    recipientEmail: row.recipientEmail,
    result: "sent" as const,
    type: "token" as const,
  }));
}

export type PaymentLinkPreview = PaymentLinkEligibility & {
  productionLiveReady: boolean;
  productionBlockReason: string | null;
  provider: "PAYPAL";
  environment: string;
  orderId: string;
  orderNumber: string;
  total: number;
  pendingAmount: number;
  currency: "MXN";
  customerEmail: string;
  branchName: string | null;
  paymentMethod: string | null;
  paymentStatus: string;
  lastUpdatedAt: string | null;
  reconciliation: string | null;
  sandboxHistorical: boolean;
  allowCopy: boolean;
  allowSend: boolean;
  activeLinkExpiresAt: string | null;
  lastNotification: {
    at: string;
    status: string;
    recipient: string | null;
    type: string;
  } | null;
  preview: { subject: string; html: string; text: string };
  history: Array<{
    tokenId: number;
    createdAt: string;
    recipientEmail: string | null;
    result: "sent" | "failed";
    type?: string;
  }>;
};

export async function previewPaymentLink(input: {
  orderId: string;
  storefrontBase: string;
}): Promise<PaymentLinkPreview> {
  await ensurePaymentLinkTokensTable();
  const bundle = await loadOrderBundle(input.orderId);
  if (!bundle) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
  const { eligibility, inspection, gatewayStatus } = await evaluateEligibility(bundle);
  const sandboxHistorical = isSandboxPayment({
    environment: bundle.payment?.environment,
    paymentLinkUrl: bundle.order.paymentLinkUrl,
  });
  const previewUrl = `${input.storefrontBase.replace(/\/$/, "")}${PAYMENT_LINK_PREVIEW_PATH}`;
  const preview = buildPaymentLinkEmail({
    orderNumber: bundle.order.orderNumber,
    total: Number(bundle.order.total),
    customerFirstName: customerFirstName(bundle.order.customerName),
    branchName: bundle.branchName,
    branchPhone: bundle.branchPhone,
    payUrl: previewUrl,
  });
  const [active] = await db
    .select()
    .from(paymentLinkTokensTable)
    .where(
      and(
        eq(paymentLinkTokensTable.orderId, bundle.order.id),
        isNull(paymentLinkTokensTable.revokedAt),
      ),
    )
    .orderBy(desc(paymentLinkTokensTable.createdAt))
    .limit(1);
  const activeOk =
    active &&
    active.expiresAt.getTime() > Date.now() &&
    Boolean(active.tokenCiphertext);
  const pendingAmount = Math.max(0, Number(bundle.order.total) - Number(bundle.order.amountPaid || 0));
  return {
    ...eligibility,
    productionLiveReady: inspection.productionLiveReady,
    productionBlockReason: inspection.productionBlockReason,
    provider: "PAYPAL",
    environment: inspection.environment,
    orderId: bundle.order.id,
    orderNumber: bundle.order.orderNumber,
    total: Number(bundle.order.total),
    pendingAmount,
    currency: "MXN",
    customerEmail: bundle.order.customerEmail,
    branchName: bundle.branchName,
    paymentMethod: bundle.order.paymentMethod,
    paymentStatus: bundle.order.paymentStatus,
    lastUpdatedAt: (bundle.order.updatedAt ?? bundle.order.createdAt)?.toISOString?.() ?? null,
    reconciliation:
      eligibility.code === "requires_reconciliation"
        ? eligibility.message
        : gatewayStatus === "capture_pending" || gatewayStatus === "unknown"
          ? "Requiere conciliación."
          : null,
    sandboxHistorical,
    allowCopy: eligibility.allowSend,
    allowSend: eligibility.allowSend,
    activeLinkExpiresAt: activeOk ? active!.expiresAt.toISOString() : null,
    lastNotification: await loadLastEmailNotification(bundle.order.id),
    preview: { subject: preview.subject, html: preview.html, text: preview.text },
    history: await loadHistory(bundle.order.id),
  };
}

export type EnsurePaymentLinkResult = {
  orderId: string;
  tokenId: number;
  token: string;
  url: string;
  expiresAt: string;
  reused: boolean;
};

export async function ensureActivePaymentLink(input: {
  orderId: string;
  storefrontBase: string;
  actorUserId?: string | null;
  recipientEmail?: string | null;
}): Promise<EnsurePaymentLinkResult> {
  await ensurePaymentLinkTokensTable();
  const bundle = await loadOrderBundle(input.orderId);
  if (!bundle) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
  const { eligibility } = await evaluateEligibility(bundle);
  if (!eligibility.allowSend) {
    throw new PaymentGatewayError(
      eligibility.code.toUpperCase(),
      eligibility.message,
      httpStatusForCode(eligibility.code),
    );
  }

  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, input.orderId)).for("update");
    if (!order) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
    if (order.paymentStatus === "paid") {
      throw new PaymentGatewayError("PAID", "Este pedido ya está pagado.", 409);
    }
    if (order.status === "cancelled" || order.paymentStatus === "cancelled") {
      throw new PaymentGatewayError("CANCELLED", "El pedido está cancelado.", 409);
    }
    const [existing] = await tx
      .select()
      .from(paymentLinkTokensTable)
      .where(
        and(
          eq(paymentLinkTokensTable.orderId, order.id),
          isNull(paymentLinkTokensTable.revokedAt),
        ),
      )
      .orderBy(desc(paymentLinkTokensTable.createdAt))
      .limit(1);

    if (
      existing &&
      existing.expiresAt.getTime() > Date.now() &&
      existing.tokenCiphertext &&
      amountsMatch(Number(existing.amount), Number(order.total))
    ) {
      const plain = decryptSecret(existing.tokenCiphertext);
      if (plain && /^[a-f0-9]{48}$/i.test(plain)) {
        if (input.recipientEmail) {
          await tx
            .update(paymentLinkTokensTable)
            .set({ recipientEmail: input.recipientEmail })
            .where(eq(paymentLinkTokensTable.id, existing.id));
        }
        return {
          orderId: order.id,
          tokenId: existing.id,
          token: plain,
          url: paymentRecoveryUrl(input.storefrontBase, plain),
          expiresAt: existing.expiresAt.toISOString(),
          reused: true,
        };
      }
    }

    await tx
      .update(paymentLinkTokensTable)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(paymentLinkTokensTable.orderId, order.id), isNull(paymentLinkTokensTable.revokedAt)),
      );
    const token = generatePaymentLinkToken();
    const expiresAt = new Date(Date.now() + PAYMENT_LINK_TTL_MS);
    let ciphertext: string;
    try {
      ciphertext = encryptSecret(token);
    } catch {
      throw new PaymentGatewayError(
        "SECRETS_KEY_REQUIRED",
        "PAYMENT_SECRETS_KEY es requerida para generar enlaces reutilizables.",
        503,
      );
    }
    const [inserted] = await tx
      .insert(paymentLinkTokensTable)
      .values({
        orderId: order.id,
        tokenHash: hashPaymentLinkToken(token),
        tokenCiphertext: ciphertext,
        amount: Number(order.total),
        currency: "MXN",
        provider: "PAYPAL",
        createdByUserId: input.actorUserId ?? null,
        recipientEmail: input.recipientEmail ?? null,
        expiresAt,
      })
      .returning();
    return {
      orderId: order.id,
      tokenId: inserted.id,
      token,
      url: paymentRecoveryUrl(input.storefrontBase, token),
      expiresAt: inserted.expiresAt.toISOString(),
      reused: false,
    };
  });
}

export async function copyPaymentLink(input: {
  orderId: string;
  storefrontBase: string;
  actorUserId?: string | null;
}): Promise<{ url: string; expiresAt: string; tokenId: number; reused: boolean }> {
  const ensured = await ensureActivePaymentLink({
    orderId: input.orderId,
    storefrontBase: input.storefrontBase,
    actorUserId: input.actorUserId,
  });
  await writeOrderAudit({
    orderId: ensured.orderId,
    actorUserId: input.actorUserId,
    action: "PAYMENT_LINK_COPIED",
    payload: { tokenId: ensured.tokenId, reused: ensured.reused },
  });
  await recordNotification({
    orderId: ensured.orderId,
    type: "copied",
    status: "accepted",
    actorUserId: input.actorUserId,
    tokenId: ensured.tokenId,
  });
  return {
    url: ensured.url,
    expiresAt: ensured.expiresAt,
    tokenId: ensured.tokenId,
    reused: ensured.reused,
  };
}

export type SendPaymentLinkResult = {
  orderId: string;
  tokenId: number;
  recipient: string;
  expiresAt: string;
};

export async function sendPaymentLinkEmail(input: {
  orderId: string;
  storefrontBase: string;
  actorUserId?: string | null;
  recipient?: string | null;
  source?: "manual_email" | "auto_email";
}): Promise<SendPaymentLinkResult> {
  await ensurePaymentLinkTokensTable();
  const bundle = await loadOrderBundle(input.orderId);
  if (!bundle) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
  const recipient =
    normalizePaymentLinkRecipient(input.recipient) ||
    normalizePaymentLinkRecipient(bundle.order.customerEmail);
  if (!recipient) {
    throw new PaymentGatewayError("INVALID_RECIPIENT", "El correo del destinatario no es válido", 400);
  }

  const { eligibility } = await evaluateEligibility(bundle);
  if (!eligibility.allowSend) {
    throw new PaymentGatewayError(
      eligibility.code.toUpperCase(),
      eligibility.message,
      httpStatusForCode(eligibility.code),
    );
  }

  const notifyType = input.source === "auto_email" ? "auto_email" : "manual_email";
  const lockKey = createHash("sha256").update(`payment-link-send:${input.orderId}`).digest().readInt32BE(0);
  await pool.query("SELECT pg_advisory_lock($1)", [lockKey]);
  try {
    if (input.source !== "auto_email" && input.actorUserId) {
      const [recent] = await db
        .select()
        .from(paymentLinkNotificationsTable)
        .where(
          and(
            eq(paymentLinkNotificationsTable.orderId, input.orderId),
            eq(paymentLinkNotificationsTable.type, "manual_email"),
            eq(paymentLinkNotificationsTable.actorUserId, input.actorUserId),
            eq(paymentLinkNotificationsTable.status, "accepted"),
          ),
        )
        .orderBy(desc(paymentLinkNotificationsTable.createdAt))
        .limit(1);
      if (recent && Date.now() - recent.createdAt.getTime() < PAYMENT_LINK_SEND_COOLDOWN_MS) {
        throw new PaymentGatewayError(
          "PAYMENT_LINK_SEND_IN_PROGRESS",
          "El enlace ya se está enviando. Espera unos segundos.",
          409,
        );
      }
    }

    const ensured = await ensureActivePaymentLink({
      orderId: input.orderId,
      storefrontBase: input.storefrontBase,
      actorUserId: input.actorUserId,
      recipientEmail: recipient,
    });

    const content = buildPaymentLinkEmail({
      orderNumber: bundle.order.orderNumber,
      total: Number(bundle.order.total),
      customerFirstName: customerFirstName(bundle.order.customerName),
      branchName: bundle.branchName,
      branchPhone: bundle.branchPhone,
      payUrl: ensured.url,
    });
    const jobId = `payment-link-${ensured.tokenId}-${Date.now()}`;
    try {
      const stored = await loadStoredMailboxes();
      const mailbox = mailboxSendConfig("customer", stored);
      let providerId: string;
      if (paymentLinkMailer) {
        providerId = await paymentLinkMailer(
          {
            to: recipient,
            subject: content.subject,
            html: content.html,
            text: content.text,
          },
          jobId,
        );
      } else {
        providerId = await sendReceiptEmail(
          {
            to: recipient,
            subject: content.subject,
            html: content.html,
            text: content.text,
          },
          jobId,
          { env: process.env, audience: "customer", mailbox },
        );
      }
      await writeOrderAudit({
        orderId: ensured.orderId,
        actorUserId: input.actorUserId,
        action: "PAYMENT_LINK_EMAIL_SENT",
        payload: { recipient, tokenId: ensured.tokenId, provider: "PAYPAL", source: notifyType },
      });
      await recordNotification({
        orderId: ensured.orderId,
        type: notifyType,
        recipient,
        status: "accepted",
        providerMessageId: providerId,
        actorUserId: input.actorUserId,
        tokenId: ensured.tokenId,
      });
      return {
        orderId: ensured.orderId,
        tokenId: ensured.tokenId,
        recipient,
        expiresAt: ensured.expiresAt,
      };
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw error;
      if (!ensured.reused) {
        await db
          .update(paymentLinkTokensTable)
          .set({ revokedAt: new Date() })
          .where(eq(paymentLinkTokensTable.id, ensured.tokenId));
      }
      await writeOrderAudit({
        orderId: ensured.orderId,
        actorUserId: input.actorUserId,
        action: "PAYMENT_LINK_EMAIL_FAILED",
        payload: {
          recipient,
          tokenId: ensured.tokenId,
          reason: error instanceof Error ? error.message.slice(0, 120) : "send_failed",
        },
      });
      await recordNotification({
        orderId: ensured.orderId,
        type: notifyType,
        recipient,
        status: "failed",
        actorUserId: input.actorUserId,
        tokenId: ensured.tokenId,
        errorCode: error instanceof Error ? error.message.slice(0, 80) : "send_failed",
      });
      logger.warn(
        { orderId: ensured.orderId, tokenId: ensured.tokenId, pgCode: pgCode(error) },
        "payment link email failed",
      );
      throw new PaymentGatewayError(
        "PAYMENT_LINK_EMAIL_FAILED",
        "No se pudo enviar el correo de pago.",
        503,
      );
    }
  } finally {
    await pool.query("SELECT pg_advisory_unlock($1)", [lockKey]);
  }
}

export type PublicPaymentLinkView = {
  status: "ready" | "paid" | "expired" | "used" | "revoked" | "blocked";
  code: string;
  message: string;
  orderNumber: string;
  total: number;
  currency: "MXN";
  branchName: string | null;
  paymentStatus: string;
};

function publicView(
  status: PublicPaymentLinkView["status"],
  message: string,
  bundle: LoadedOrder,
  code = status.toUpperCase(),
): PublicPaymentLinkView {
  return {
    status,
    code,
    message,
    orderNumber: bundle.order.orderNumber,
    total: Number(bundle.order.total),
    currency: "MXN",
    branchName: bundle.branchName,
    paymentStatus: bundle.order.paymentStatus,
  };
}

async function loadTokenBundle(rawToken: string) {
  await ensurePaymentLinkTokensTable();
  const token = String(rawToken || "").trim();
  if (!/^[a-f0-9]{48}$/i.test(token)) return null;
  const [row] = await db
    .select()
    .from(paymentLinkTokensTable)
    .where(eq(paymentLinkTokensTable.tokenHash, hashPaymentLinkToken(token)));
  if (!row) return null;
  const bundle = await loadOrderBundle(row.orderId);
  if (!bundle) return null;
  return { token, row, bundle };
}

function tokenAmountMismatch(
  row: typeof paymentLinkTokensTable.$inferSelect,
  bundle: LoadedOrder,
): boolean {
  return !amountsMatch(Number(row.amount), Number(bundle.order.total));
}

export async function inspectPublicPaymentLink(rawToken: string): Promise<PublicPaymentLinkView> {
  const loaded = await loadTokenBundle(rawToken);
  if (!loaded) {
    throw new PaymentGatewayError("PAYMENT_LINK_NOT_FOUND", "El enlace no es válido.", 404);
  }
  const { row, bundle } = loaded;
  if (bundle.order.paymentStatus === "paid") {
    return publicView("paid", "Tu pago ya está confirmado.", bundle, "PAID");
  }
  if (row.revokedAt) {
    return publicView("revoked", "Este enlace ya no está disponible.", bundle, "REVOKED");
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    return publicView("expired", "Este enlace caducó. Pide uno nuevo a la sucursal.", bundle, "EXPIRED");
  }
  if (tokenAmountMismatch(row, bundle)) {
    return publicView(
      "blocked",
      "Requiere conciliación.",
      bundle,
      "REQUIRES_RECONCILIATION",
    );
  }
  const { eligibility, gatewayStatus } = await evaluateEligibility(bundle);
  if (row.usedAt) {
    if (eligibility.allowSend && gatewayStatus === "pending_reusable") {
      return publicView("ready", "Puedes completar tu pago con PayPal.", bundle, "READY");
    }
    return publicView("used", "Este enlace ya se usó.", bundle, "USED");
  }
  if (!eligibility.allowSend) {
    if (eligibility.code === "paid") {
      return publicView("paid", "Tu pago ya está confirmado.", bundle, "PAID");
    }
    return publicView("blocked", eligibility.message, bundle, eligibility.code.toUpperCase());
  }
  return publicView("ready", "Puedes completar tu pago con PayPal.", bundle, "READY");
}

export async function startPaymentLinkCheckout(input: {
  rawToken: string;
  storefrontBase: string;
  apiBase: string;
}): Promise<{ redirectUrl: string; reused: boolean }> {
  const loaded = await loadTokenBundle(input.rawToken);
  if (!loaded) throw new PaymentGatewayError("PAYMENT_LINK_NOT_FOUND", "El enlace no es válido.", 404);
  const { token, row, bundle } = loaded;
  if (bundle.order.paymentStatus === "paid") {
    throw new PaymentGatewayError("PAID", "Tu pago ya está confirmado.", 409);
  }
  if (row.revokedAt) throw new PaymentGatewayError("REVOKED", "Este enlace ya no está disponible.", 409);
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new PaymentGatewayError("EXPIRED", "Este enlace caducó.", 409);
  }
  if (tokenAmountMismatch(row, bundle)) {
    throw new PaymentGatewayError(
      "REQUIRES_RECONCILIATION",
      "Requiere conciliación.",
      409,
    );
  }
  const { eligibility, inspection } = await evaluateEligibility(bundle);
  if (!eligibility.allowSend) {
    throw new PaymentGatewayError(
      eligibility.code.toUpperCase(),
      eligibility.message,
      httpStatusForCode(eligibility.code),
    );
  }
  const session = await startGatewayCheckout({
    orderId: bundle.order.id,
    storefrontBase: input.storefrontBase,
    apiBase: input.apiBase,
    credentials: inspection.credentials,
    recovery: {
      forcePaypal: true,
      skipSandboxReuse: true,
      reuseOnly: Boolean(row.usedAt),
      returnToken: token,
    },
  });
  if (!row.usedAt) {
    await db
      .update(paymentLinkTokensTable)
      .set({ usedAt: new Date() })
      .where(and(eq(paymentLinkTokensTable.id, row.id), isNull(paymentLinkTokensTable.usedAt)));
  }
  return { redirectUrl: session.redirectUrl, reused: false };
}

export async function syncPaymentLink(input: {
  rawToken: string;
}): Promise<{ paymentStatus: string; reason: string }> {
  const loaded = await loadTokenBundle(input.rawToken);
  if (!loaded) throw new PaymentGatewayError("PAYMENT_LINK_NOT_FOUND", "El enlace no es válido.", 404);
  const inspection = await paypalInspection();
  if (!inspection.productionLiveReady) {
    throw new PaymentGatewayError(
      "LIVE_NOT_READY",
      paymentLinkEligibilityMessage("live_not_ready"),
      503,
    );
  }
  if (
    isSandboxPayment({
      environment: loaded.bundle.payment?.environment,
      paymentLinkUrl: loaded.bundle.order.paymentLinkUrl,
    })
  ) {
    return { paymentStatus: loaded.bundle.order.paymentStatus, reason: "sandbox_ignored" };
  }
  const result = await reconcileGatewayPayment({
    orderId: loaded.bundle.order.id,
    credentials: inspection.credentials,
    forceProvider: "PAYPAL",
  });
  return { paymentStatus: result.paymentStatus, reason: result.reason };
}
