import { desc, eq } from "drizzle-orm";
import { db, orderPaymentsTable, ordersTable } from "@workspace/db";
import { writeOrderAudit } from "../order-audit.ts";
import { logger } from "../logger.ts";
import { inspectPayPalCheckout } from "./gateways/paypal.ts";
import {
  decideFinanceSyncWrite,
  receivablePatchFromBreakdown,
} from "./gateways/receivable-breakdown.ts";
import { loadExecutableGatewayCredentials } from "./resolve.ts";
import { PaymentGatewayError } from "./gateways/types.ts";
import { ensureCriticalSchema } from "../ensure-critical-schema.ts";

export type PaypalFinanceSyncResult = {
  ok: true;
  synced: boolean;
  feePending: boolean;
  payment: {
    grossAmount: number | null;
    paypalFee: number | null;
    netAmount: number | null;
    feeCurrency: string | null;
    receivableSyncedAt: string | null;
    receivableSource: "settle" | "admin_sync" | null;
  };
  paypal: {
    environment: "sandbox" | "live";
    checkoutId: string;
    captureId: string | null;
    captureStatus: string | null;
    amount: number | null;
    currency: string | null;
  };
};

export class PaypalFinanceSyncError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = "PaypalFinanceSyncError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * READ-ONLY PayPal GET + idempotent write of receivable columns only.
 * Never calls /capture, /refund, or /void. Never changes payment_status.
 */
export async function syncPaypalFinanceForOrder(input: {
  orderId: string;
  actorUserId?: string | null;
}): Promise<PaypalFinanceSyncResult> {
  await ensureCriticalSchema();
  const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, input.orderId));
  if (!order) throw new PaypalFinanceSyncError("ORDER_NOT_FOUND", "Pedido no encontrado", 404);

  const [payment] = await db
    .select()
    .from(orderPaymentsTable)
    .where(eq(orderPaymentsTable.orderId, order.id))
    .orderBy(desc(orderPaymentsTable.id))
    .limit(1);

  const checkoutId = payment?.providerCheckoutId?.trim() || "";
  if (!checkoutId) {
    throw new PaypalFinanceSyncError("MISSING_CHECKOUT", "Falta el checkout id de PayPal", 400);
  }

  let credentials;
  try {
    credentials = await loadExecutableGatewayCredentials("PAYPAL");
  } catch (error) {
    const coded = error as PaymentGatewayError;
    throw new PaypalFinanceSyncError(
      coded.code ?? "PAYPAL_CREDENTIALS",
      coded.message ?? "No se pudieron cargar credenciales PayPal",
      coded.status ?? 503,
    );
  }

  let inspect;
  try {
    inspect = await inspectPayPalCheckout(credentials, checkoutId);
  } catch (error) {
    const coded = error as PaymentGatewayError;
    throw new PaypalFinanceSyncError(
      coded.code ?? "PAYPAL_INSPECT_FAILED",
      coded.message ?? "No se pudo consultar PayPal",
      coded.status ?? 502,
    );
  }

  const primaryCapture =
    inspect.captures.find((c) => (c.status || "").toUpperCase() === "COMPLETED") ??
    inspect.captures[0] ??
    null;

  const decision = decideFinanceSyncWrite({
    storeCaptureId: payment?.providerPaymentId ?? order.paymentReference ?? null,
    storeAmountPaid: order.amountPaid == null ? null : Number(order.amountPaid),
    storeCurrency: payment?.currency ?? "MXN",
    storeEnvironment: payment?.environment === "sandbox" || payment?.environment === "live"
      ? payment.environment
      : null,
    paypalCaptureId: primaryCapture?.id ?? inspect.payment.providerPaymentId ?? null,
    paypalAmount: primaryCapture?.amount ?? inspect.amount,
    paypalCurrency: primaryCapture?.currency ?? inspect.currency,
    paypalEnvironment: inspect.environment,
    paypalCaptureStatus: primaryCapture?.status ?? null,
  });

  if (!decision.ok) {
    throw new PaypalFinanceSyncError(decision.code, decision.error, 409, {
      store: {
        paymentStatus: order.paymentStatus,
        amountPaid: order.amountPaid,
        providerPaymentId: payment?.providerPaymentId ?? null,
        environment: payment?.environment ?? null,
      },
      paypal: {
        environment: inspect.environment,
        checkoutId: inspect.checkoutId,
        captureId: primaryCapture?.id ?? null,
        captureStatus: primaryCapture?.status ?? null,
        amount: primaryCapture?.amount ?? inspect.amount,
        currency: primaryCapture?.currency ?? inspect.currency,
      },
    });
  }

  const receivable = inspect.payment.receivable;
  const feePending = !receivable?.raw || receivable.paypalFee == null;
  const now = new Date();

  if (payment && receivable?.raw) {
    const patch = receivablePatchFromBreakdown(receivable, "admin_sync", now);
    await db
      .update(orderPaymentsTable)
      .set({
        grossAmount: patch.grossAmount,
        paypalFee: patch.paypalFee,
        netAmount: patch.netAmount,
        feeCurrency: patch.feeCurrency,
        receivableBreakdown: patch.receivableBreakdown,
        receivableSyncedAt: patch.receivableSyncedAt,
        receivableSource: patch.receivableSource,
      })
      .where(eq(orderPaymentsTable.id, payment.id));
  } else if (payment) {
    // Mark sync attempt without inventing fee/net zeros.
    await db
      .update(orderPaymentsTable)
      .set({
        receivableSyncedAt: now,
        receivableSource: "admin_sync",
      })
      .where(eq(orderPaymentsTable.id, payment.id));
  }

  await writeOrderAudit({
    orderId: order.id,
    action: "PAYPAL_FINANCE_SYNC",
    actorUserId: input.actorUserId ?? null,
    payload: {
      checkoutId: inspect.checkoutId,
      captureId: primaryCapture?.id ?? null,
      environment: inspect.environment,
      feePending,
      grossAmount: receivable?.grossAmount ?? null,
      paypalFee: receivable?.paypalFee ?? null,
      netAmount: receivable?.netAmount ?? null,
    },
  });

  logger.info(
    {
      orderId: order.id,
      checkoutId: inspect.checkoutId,
      feePending,
      environment: inspect.environment,
    },
    "paypal finance sync completed",
  );

  return {
    ok: true,
    synced: true,
    feePending,
    payment: {
      grossAmount: receivable?.grossAmount ?? payment?.grossAmount ?? null,
      paypalFee: receivable?.paypalFee ?? payment?.paypalFee ?? null,
      netAmount: receivable?.netAmount ?? payment?.netAmount ?? null,
      feeCurrency: receivable?.currency ?? payment?.feeCurrency ?? null,
      receivableSyncedAt: now.toISOString(),
      receivableSource: "admin_sync",
    },
    paypal: {
      environment: inspect.environment,
      checkoutId: inspect.checkoutId,
      captureId: primaryCapture?.id ?? null,
      captureStatus: primaryCapture?.status ?? null,
      amount: primaryCapture?.amount ?? inspect.amount,
      currency: primaryCapture?.currency ?? inspect.currency,
    },
  };
}
