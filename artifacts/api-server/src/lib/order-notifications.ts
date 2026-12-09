import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  orderEmailJobsTable,
  ordersTable,
  paymentLinkNotificationsTable,
} from "@workspace/db";
import { sendReceiptEmail } from "../../order-email-transport.mjs";
import { logger } from "./logger.ts";
import { writeOrderAudit } from "./order-audit.ts";
import { previewPaymentLink, sendPaymentLinkEmail } from "./payments/payment-link.ts";
import { isSandboxPayPalUrl } from "./payments/sandbox-lock.ts";

export type NotificationEntry = {
  id: string;
  source: "order_email" | "payment_link";
  type: string;
  typeLabel: string;
  event: string;
  createdAt: string;
  recipient: string | null;
  subject: string | null;
  status: string;
  statusLabel: string;
  provider: string | null;
  providerMessageId: string | null;
  attempts: number | null;
  error: string | null;
  canPreview: boolean;
  canResend: boolean;
  resendBlockedReason: string | null;
};

const STATUS_LABELS: Record<string, string> = {
  pending: "En cola",
  scheduled: "Programado",
  sending: "Enviando",
  sent: "Aceptado por proveedor",
  accepted: "Aceptado por proveedor",
  failed: "Fallido",
  cancelled: "Cancelado",
  bounced: "Rebotado",
  delivered: "Entregado",
  not_scheduled: "No programado",
  copied: "Copiado",
};

const TYPE_LABELS: Record<string, string> = {
  order_created_receipt_customer: "Pedido recibido (cliente)",
  order_created_receipt_branch: "Pedido recibido (sucursal)",
  payment_link_manual_email: "Enlace de pago enviado",
  payment_link_auto_email: "Enlace de pago (auto)",
  payment_link_copied: "Enlace de pago copiado",
};

function mapStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

function subjectFromSendPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const subject = (payload as { subject?: unknown }).subject;
  return typeof subject === "string" ? subject : null;
}

function providerFromSendPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const provider = (payload as { provider?: unknown }).provider;
  return typeof provider === "string" ? provider : null;
}

const resendBuckets = new Map<string, number>();

function assertResendRateLimit(key: string, cooldownMs = 30_000) {
  const last = resendBuckets.get(key) ?? 0;
  const now = Date.now();
  if (now - last < cooldownMs) {
    throw Object.assign(new Error("Espera unos segundos antes de reenviar"), {
      code: "RESEND_RATE_LIMIT",
      status: 429,
    });
  }
  resendBuckets.set(key, now);
}

export async function listOrderNotifications(orderId: string): Promise<NotificationEntry[]> {
  const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, orderId));
  if (!order) return [];

  const emailJobs = await db
    .select()
    .from(orderEmailJobsTable)
    .where(eq(orderEmailJobsTable.orderId, orderId))
    .orderBy(desc(orderEmailJobsTable.createdAt));

  const linkNotes = await db
    .select()
    .from(paymentLinkNotificationsTable)
    .where(eq(paymentLinkNotificationsTable.orderId, orderId))
    .orderBy(desc(paymentLinkNotificationsTable.createdAt));

  const entries: NotificationEntry[] = [];

  for (const job of emailJobs) {
    const type =
      job.audience === "branch"
        ? "order_created_receipt_branch"
        : "order_created_receipt_customer";
    const canResend = job.status === "sent" || job.status === "failed";
    entries.push({
      id: `email:${job.id}`,
      source: "order_email",
      type,
      typeLabel: TYPE_LABELS[type] ?? type,
      event: "ORDER_CREATED",
      createdAt: job.createdAt.toISOString(),
      recipient: job.recipient,
      subject: subjectFromSendPayload(job.sendPayload),
      status: job.status,
      statusLabel: mapStatusLabel(job.status),
      provider: providerFromSendPayload(job.sendPayload) ?? (job.providerId ? "smtp_or_resend" : null),
      providerMessageId: job.providerId,
      attempts: job.attempts,
      error: job.lastError,
      canPreview: Boolean(job.sendPayload),
      canResend,
      resendBlockedReason: canResend ? null : "Solo se puede reenviar recibos enviados o fallidos",
    });
  }

  for (const note of linkNotes) {
    const type =
      note.type === "auto_email"
        ? "payment_link_auto_email"
        : note.type === "copied"
          ? "payment_link_copied"
          : "payment_link_manual_email";
    const sandbox = isSandboxPayPalUrl(order.paymentLinkUrl);
    let canResend = note.type === "manual_email" || note.type === "auto_email";
    let resendBlockedReason: string | null = null;
    if (note.type === "copied") {
      canResend = false;
      resendBlockedReason = "Las copias de enlace no se reenvían como correo";
    } else if (sandbox) {
      canResend = false;
      resendBlockedReason = "No se reenvían enlaces Sandbox";
    } else if (order.paymentStatus === "paid") {
      canResend = false;
      resendBlockedReason = "El pedido ya está pagado";
    }

    entries.push({
      id: `plink:${note.id}`,
      source: "payment_link",
      type,
      typeLabel: TYPE_LABELS[type] ?? type,
      event: "PAYMENT_PENDING",
      createdAt: note.createdAt.toISOString(),
      recipient: note.recipient,
      subject: null,
      status: note.status,
      statusLabel: mapStatusLabel(note.status === "accepted" ? "accepted" : note.status),
      provider: "smtp_or_resend",
      providerMessageId: note.providerMessageId,
      attempts: null,
      error: note.errorCode,
      canPreview: note.type !== "copied",
      canResend,
      resendBlockedReason,
    });
  }

  return entries.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function previewOrderNotification(input: {
  orderId: string;
  entryId: string;
  storefrontBase: string;
}): Promise<{ subject: string; html: string; text: string | null; recipient: string | null }> {
  const { orderId, entryId } = input;
  if (entryId.startsWith("email:")) {
    const jobId = entryId.slice("email:".length);
    const [job] = await db
      .select()
      .from(orderEmailJobsTable)
      .where(and(eq(orderEmailJobsTable.id, jobId), eq(orderEmailJobsTable.orderId, orderId)));
    if (!job?.sendPayload || typeof job.sendPayload !== "object") {
      throw Object.assign(new Error("No hay contenido congelado para este correo"), {
        code: "PREVIEW_UNAVAILABLE",
        status: 404,
      });
    }
    const payload = job.sendPayload as Record<string, unknown>;
    return {
      subject: typeof payload.subject === "string" ? payload.subject : "(sin asunto)",
      html: typeof payload.html === "string" ? payload.html : "<p>(sin HTML)</p>",
      text: typeof payload.text === "string" ? payload.text : null,
      recipient: job.recipient,
    };
  }

  if (entryId.startsWith("plink:")) {
    const preview = await previewPaymentLink({
      orderId,
      storefrontBase: input.storefrontBase,
    });
    return {
      subject: preview.preview?.subject ?? "Enlace de pago",
      html: preview.preview?.html ?? "<p>(sin HTML)</p>",
      text: preview.preview?.text ?? null,
      recipient: preview.customerEmail ?? null,
    };
  }

  throw Object.assign(new Error("Notificación no encontrada"), {
    code: "NOT_FOUND",
    status: 404,
  });
}

export async function resendOrderNotification(input: {
  orderId: string;
  entryId: string;
  actorUserId: string;
  storefrontBase: string;
  confirmed: boolean;
}): Promise<{ ok: true; entryId: string }> {
  if (!input.confirmed) {
    throw Object.assign(new Error("Se requiere confirmación para reenviar"), {
      code: "CONFIRMATION_REQUIRED",
      status: 400,
    });
  }

  const entries = await listOrderNotifications(input.orderId);
  const entry = entries.find((e) => e.id === input.entryId);
  if (!entry) {
    throw Object.assign(new Error("Notificación no encontrada"), { code: "NOT_FOUND", status: 404 });
  }
  if (!entry.canResend) {
    throw Object.assign(new Error(entry.resendBlockedReason ?? "Reenvío no permitido"), {
      code: "RESEND_BLOCKED",
      status: 409,
    });
  }

  assertResendRateLimit(`${input.actorUserId}:${input.entryId}`);

  if (entry.source === "order_email") {
    const jobId = entry.id.slice("email:".length);
    const [job] = await db
      .select()
      .from(orderEmailJobsTable)
      .where(and(eq(orderEmailJobsTable.id, jobId), eq(orderEmailJobsTable.orderId, input.orderId)));
    if (!job?.sendPayload || typeof job.sendPayload !== "object") {
      throw Object.assign(new Error("No hay payload congelado para reenviar"), {
        code: "RESEND_UNAVAILABLE",
        status: 409,
      });
    }

    const payload = job.sendPayload as Record<string, unknown>;
    const idempotencyKey = `resend/${job.id}/${createHash("sha256")
      .update(`${Date.now()}`)
      .digest("hex")
      .slice(0, 12)}`;

    try {
      const providerId = await sendReceiptEmail(payload, idempotencyKey, {
        audience: job.audience,
      });
      await db
        .update(orderEmailJobsTable)
        .set({
          status: "sent",
          sentAt: new Date(),
          providerId: typeof providerId === "string" ? providerId : job.providerId,
          lastError: null,
          attempts: (job.attempts ?? 0) + 1,
        })
        .where(eq(orderEmailJobsTable.id, job.id));
    } catch (error) {
      await db
        .update(orderEmailJobsTable)
        .set({
          status: "failed",
          lastError: error instanceof Error ? error.message.slice(0, 500) : "resend_failed",
          attempts: (job.attempts ?? 0) + 1,
        })
        .where(eq(orderEmailJobsTable.id, job.id));
      throw error;
    }

    await writeOrderAudit({
      orderId: input.orderId,
      action: "ORDER_EMAIL_RESENT",
      actorUserId: input.actorUserId,
      payload: {
        jobId: job.id,
        audience: job.audience,
        recipient: job.recipient,
        previousProviderId: job.providerId,
        previousSentAt: job.sentAt?.toISOString() ?? null,
        originalStatus: job.status,
      },
    });

    return { ok: true, entryId: entry.id };
  }

  const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, input.orderId));
  if (!order) {
    throw Object.assign(new Error("Pedido no encontrado"), { code: "NOT_FOUND", status: 404 });
  }
  if (isSandboxPayPalUrl(order.paymentLinkUrl)) {
    throw Object.assign(new Error("No se reenvían enlaces Sandbox"), {
      code: "SANDBOX_BLOCKED",
      status: 409,
    });
  }

  await sendPaymentLinkEmail({
    orderId: input.orderId,
    storefrontBase: input.storefrontBase,
    actorUserId: input.actorUserId,
    recipient: entry.recipient || order.customerEmail,
    source: "manual_email",
  });

  await writeOrderAudit({
    orderId: input.orderId,
    action: "PAYMENT_LINK_EMAIL_RESENT",
    actorUserId: input.actorUserId,
    payload: {
      sourceEntryId: entry.id,
      recipient: entry.recipient,
    },
  });

  logger.info({ orderId: input.orderId, entryId: entry.id }, "notification resent");
  return { ok: true, entryId: entry.id };
}

export function __resetResendBucketsForTests() {
  resendBuckets.clear();
}
