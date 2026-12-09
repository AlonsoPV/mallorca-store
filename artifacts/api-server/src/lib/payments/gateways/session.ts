import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, orderPaymentsTable, ordersTable, paymentEventsTable } from "@workspace/db";
import { commitOrderReservations, releaseOrderReservations } from "../../inventory-hold.ts";
import {
  needsInventoryCommitRecovery,
  recoverInventoryCommitForOrder,
  scheduleInventoryCommitRecovery,
} from "../../inventory-commit-recovery.ts";
import { logger } from "../../logger.ts";
import { writeOrderAudit } from "../../order-audit.ts";
import { decideGatewayOutcome, shouldReuseCheckoutSession } from "./outcome.ts";
import { createMercadoPagoGateway } from "./mercado-pago.ts";
import { createPayPalGateway } from "./paypal.ts";
import { assertValidPayPalReturnUrls } from "../public-url.ts";
import {
  enforceSandboxCredentials,
  isLivePayPalUrl,
  isSandboxPayPalUrl,
} from "../sandbox-lock.ts";
import { webhookEventInsertResult, webhookEventKey } from "./webhook-event.ts";
import {
  gatewayCodeForMethod,
  gatewayCredentialsReady,
  type CheckoutSession,
  type GatewayCode,
  type GatewayCredentials,
  type GatewayPayment,
  type GatewayWebhookRequest,
  type PaymentGateway,
} from "./types.ts";
import { PaymentGatewayError } from "./types.ts";
import { receivablePatchFromBreakdown } from "./receivable-breakdown.ts";
import { pgCode } from "../../pg-code.ts";
import type { PaymentEnvironmentMode } from "../credentials-env.ts";

function receivableColumnsFromPayment(
  payment: GatewayPayment,
  source: "settle" | "admin_sync",
  now: Date,
) {
  const receivable = payment.receivable;
  if (!receivable?.raw) return null;
  return receivablePatchFromBreakdown(receivable, source, now);
}

const gateways: Record<GatewayCode, PaymentGateway> = {
  MERCADO_PAGO: createMercadoPagoGateway(),
  PAYPAL: createPayPalGateway(),
};

export function getPaymentGateway(code: GatewayCode): PaymentGateway {
  return gateways[code];
}

export function detectPaymentEnvironment(input: {
  environment?: string | null;
  paymentLinkUrl?: string | null;
}): PaymentEnvironmentMode | null {
  if (input.environment === "sandbox" || input.environment === "live") {
    return input.environment;
  }
  if (isSandboxPayPalUrl(input.paymentLinkUrl)) return "sandbox";
  if (isLivePayPalUrl(input.paymentLinkUrl)) return "live";
  return null;
}

export function assertMatchingOrderEnvironment(input: {
  order: { id: string; paymentLinkUrl?: string | null };
  payment?: { environment?: string | null } | null;
  activeEnvironment: PaymentEnvironmentMode;
}): void {
  const orderEnv = detectPaymentEnvironment({
    environment: input.payment?.environment ?? null,
    paymentLinkUrl: input.order.paymentLinkUrl ?? null,
  });
  if (orderEnv && orderEnv !== input.activeEnvironment) {
    throw new PaymentGatewayError(
      "PAYMENT_ENVIRONMENT_MISMATCH",
      `Order payment belongs to ${orderEnv} environment while active mode is ${input.activeEnvironment}`,
      409,
    );
  }
}

function storefrontReturnUrls(base: string, orderId: string, token: string) {
  const root = `${base.replace(/\/$/, "")}/pedido/${orderId}/${token}`;
  return {
    returnUrl: `${root}?pago=ok`,
    pendingUrl: `${root}?pago=pendiente`,
    cancelUrl: `${root}?pago=cancelado`,
  };
}

function recoveryReturnUrls(base: string, paymentToken: string) {
  const root = `${base.replace(/\/$/, "")}/pagar/${paymentToken}`;
  return {
    returnUrl: `${root}?pago=ok`,
    pendingUrl: `${root}?pago=pendiente`,
    cancelUrl: `${root}?pago=cancelado`,
  };
}

function notificationUrl(apiBase: string, provider: GatewayCode): string | null {
  try {
    const url = new URL(apiBase);
    if (url.protocol !== "https:") return null;
    const path = provider === "PAYPAL" ? "paypal" : "mercado-pago";
    return `${apiBase.replace(/\/$/, "")}/api/webhooks/payments/${path}`;
  } catch {
    return null;
  }
}

async function safeAudit(
  params: Parameters<typeof writeOrderAudit>[0],
): Promise<void> {
  try {
    await writeOrderAudit(params);
  } catch (error) {
    logger.warn(
      { orderId: params.orderId, action: params.action, pgCode: pgCode(error) },
      "order audit write failed",
    );
  }
}

type ExistingCheckout = {
  order: typeof ordersTable.$inferSelect;
  payment: typeof orderPaymentsTable.$inferSelect | undefined;
  session: CheckoutSession | null;
};

export type CheckoutRecoveryOptions = {
  forcePaypal?: boolean;
  skipSandboxReuse?: boolean;
  reuseOnly?: boolean;
  returnToken?: string;
};

async function loadCheckoutLock(
  orderId: string,
  provider: GatewayCode,
  recovery?: CheckoutRecoveryOptions,
): Promise<ExistingCheckout> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
    if (!recovery?.forcePaypal) {
      const methodProvider = gatewayCodeForMethod(order.paymentMethod);
      if (!methodProvider || methodProvider !== provider) {
        throw new PaymentGatewayError(
          "PAYMENT_METHOD_NOT_ONLINE",
          "This order does not use an online payment provider",
          400,
        );
      }
    } else if (provider !== "PAYPAL") {
      throw new PaymentGatewayError(
        "PAYMENT_METHOD_NOT_ONLINE",
        "This order does not use an online payment provider",
        400,
      );
    }
    if (order.paymentStatus === "paid") {
      throw new PaymentGatewayError("PAYMENT_ALREADY_RECORDED", "Payment already recorded", 409);
    }
    const [payment] = await tx
      .select()
      .from(orderPaymentsTable)
      .where(eq(orderPaymentsTable.orderId, order.id))
      .orderBy(desc(orderPaymentsTable.id))
      .limit(1);
    const paymentEnv = detectPaymentEnvironment({
      environment: payment?.environment ?? null,
      paymentLinkUrl: order.paymentLinkUrl,
    });
    const skipSandbox = Boolean(recovery?.skipSandboxReuse && paymentEnv === "sandbox");
    if (
      !skipSandbox &&
      order.paymentStatus === "processing" &&
      order.paymentLinkUrl &&
      payment?.provider === provider &&
      payment.providerCheckoutId
    ) {
      return {
        order,
        payment,
        session: {
          provider,
          redirectUrl: order.paymentLinkUrl,
          providerReference: payment.providerCheckoutId,
          mode: "redirect" as const,
        },
      };
    }
    return { order, payment: skipSandbox ? undefined : payment, session: null };
  });
}

export async function startGatewayCheckout(input: {
  orderId: string;
  storefrontBase: string;
  apiBase: string;
  credentials: GatewayCredentials;
  recovery?: CheckoutRecoveryOptions;
}): Promise<CheckoutSession> {
  if (!gatewayCredentialsReady(input.credentials)) {
    throw new PaymentGatewayError(
      "PAYMENT_PROVIDER_NOT_CONFIGURED",
      "Payment provider is not configured",
      503,
    );
  }
  const credentials = enforceSandboxCredentials(input.credentials);
  const provider = credentials.provider;
  const activeEnvironment: PaymentEnvironmentMode = credentials.sandbox ? "sandbox" : "live";
  const locked = await loadCheckoutLock(input.orderId, provider, input.recovery);

  const sandboxLocked = detectPaymentEnvironment({
    environment: locked.payment?.environment ?? null,
    paymentLinkUrl: locked.order.paymentLinkUrl,
  }) === "sandbox";
  if (!(input.recovery?.skipSandboxReuse && sandboxLocked)) {
    assertMatchingOrderEnvironment({
      order: locked.order,
      payment: locked.payment,
      activeEnvironment,
    });
  }

  const existingCheckoutId = locked.payment?.providerCheckoutId?.trim();
  // Recovery /pagar: first open creates a fresh Live checkout; don't get stuck on
  // historical PAYMENT_LINK / sandbox / orphan providerCheckoutId rows.
  const ignoreExistingForRecovery =
    Boolean(input.recovery?.forcePaypal) && !input.recovery?.reuseOnly;
  if (existingCheckoutId && !ignoreExistingForRecovery) {
    const settled = await reconcileGatewayPayment({
      orderId: locked.order.id,
      credentials,
      forceProvider: input.recovery?.forcePaypal ? "PAYPAL" : undefined,
    });
    if (settled.paymentStatus === "paid") {
      throw new PaymentGatewayError("PAYMENT_ALREADY_RECORDED", "Payment already recorded", 409);
    }
    let current;
    try {
      current = await getPaymentGateway(provider).fetchPayment(credentials, existingCheckoutId);
    } catch (error) {
      if (
        input.recovery?.forcePaypal &&
        error instanceof PaymentGatewayError &&
        (error.code === "PAYMENT_PROVIDER_REJECTED" || error.status === 404)
      ) {
        current = null;
      } else {
        throw error;
      }
    }
    if (current?.status === "approved") {
      const captured = await settleFetchedPayment({
        provider,
        payment: current,
        orderId: locked.order.id,
        eventKey: `return:${locked.order.id}:${existingCheckoutId}`,
        lookupId: existingCheckoutId,
        source: "return",
        environment: activeEnvironment,
      });
      if (captured.paymentStatus === "paid") {
        throw new PaymentGatewayError("PAYMENT_ALREADY_RECORDED", "Payment already recorded", 409);
      }
    }
    if (current && shouldReuseCheckoutSession(current) && locked.session) {
      logger.info(
        {
          orderId: locked.order.id,
          provider,
          environment: activeEnvironment,
          paypalOrderId: locked.session.providerReference,
          stage: "checkout_reuse",
        },
        "payment checkout reused",
      );
      return locked.session;
    }
    if (current && current.status !== "cancelled" && current.status !== "rejected") {
      throw new PaymentGatewayError(
        "PAYMENT_CAPTURE_PENDING",
        "Payment is still being confirmed",
        409,
      );
    }
  }
  if (input.recovery?.reuseOnly) {
    throw new PaymentGatewayError("PAYMENT_LINK_USED", "Este enlace ya se usó", 409);
  }
  const urls = input.recovery?.returnToken
    ? recoveryReturnUrls(input.storefrontBase, input.recovery.returnToken)
    : storefrontReturnUrls(input.storefrontBase, locked.order.id, locked.order.guestAccessToken);
  if (provider === "PAYPAL") {
    assertValidPayPalReturnUrls(urls);
  }
  logger.info(
    {
      orderId: locked.order.id,
      provider,
      environment: activeEnvironment,
      stage: "checkout_create",
      amount: locked.order.total,
      currency: "MXN",
    },
    "payment checkout creating",
  );
  const session = await getPaymentGateway(provider).createCheckout(credentials, {
    orderId: locked.order.id,
    orderNumber: locked.order.orderNumber,
    invoiceId: `${locked.order.id}-${randomBytes(3).toString("hex")}`,
    amount: locked.order.total,
    currency: "MXN",
    description: `Pedido ${locked.order.orderNumber}`,
    payerEmail: locked.order.customerEmail,
    notificationUrl: notificationUrl(input.apiBase, provider),
    ...urls,
  });
  await db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, locked.order.id)).for("update");
    if (!order) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
    if (order.paymentStatus === "paid") {
      throw new PaymentGatewayError("PAYMENT_ALREADY_RECORDED", "Payment already recorded", 409);
    }
    const [payment] = await tx
      .select()
      .from(orderPaymentsTable)
      .where(eq(orderPaymentsTable.orderId, order.id))
      .orderBy(desc(orderPaymentsTable.id))
      .limit(1);
    const sandboxPayment =
      detectPaymentEnvironment({
        environment: payment?.environment ?? null,
        paymentLinkUrl: order.paymentLinkUrl,
      }) === "sandbox";
    const method = input.recovery?.forcePaypal ? "PAYPAL" : (order.paymentMethod ?? provider);
    await tx
      .update(ordersTable)
      .set({
        paymentStatus: "processing",
        paymentLinkUrl: session.redirectUrl,
        ...(input.recovery?.forcePaypal ? { paymentMethod: "PAYPAL" } : {}),
      })
      .where(eq(ordersTable.id, order.id));
    if (payment && !sandboxPayment) {
      await tx
        .update(orderPaymentsTable)
        .set({
          provider,
          environment: activeEnvironment,
          status: "processing",
          providerCheckoutId: session.providerReference,
          providerPaymentId: session.providerReference,
          method,
        })
        .where(eq(orderPaymentsTable.id, payment.id));
    } else {
      await tx.insert(orderPaymentsTable).values({
        orderId: order.id,
        method,
        provider,
        environment: activeEnvironment,
        amount: order.total,
        currency: "MXN",
        status: "processing",
        providerCheckoutId: session.providerReference,
        providerPaymentId: session.providerReference,
      });
    }
    await safeAudit({
      tx,
      orderId: order.id,
      action: "PAYMENT_GATEWAY_STARTED",
      payload: {
        provider,
        environment: activeEnvironment,
        providerReference: session.providerReference,
      },
    });
  });
  logger.info(
    {
      orderId: locked.order.id,
      provider,
      environment: activeEnvironment,
      paypalOrderId: session.providerReference,
      stage: "checkout_created",
    },
    "payment checkout created",
  );
  return session;
}

async function rememberPaymentEvent(
  tx: any,
  input: {
    provider: GatewayCode;
    eventKey: string;
    orderId: string;
    lookupId: string;
    rawStatus: string;
    environment: PaymentEnvironmentMode;
  },
): Promise<"applied" | "duplicate_event"> {
  try {
    const inserted = await tx
      .insert(paymentEventsTable)
      .values({
        provider: input.provider,
        eventKey: input.eventKey,
        orderId: input.orderId,
        outcome: "received",
        payload: {
          lookupId: input.lookupId,
          rawStatus: input.rawStatus,
          environment: input.environment,
        },
      })
      .onConflictDoNothing({
        target: [paymentEventsTable.provider, paymentEventsTable.eventKey],
      })
      .returning({ id: paymentEventsTable.id });
    return webhookEventInsertResult(inserted.length);
  } catch (error) {
    if (pgCode(error) === "23505") return "duplicate_event";
    logger.warn(
      { provider: input.provider, eventKey: input.eventKey, pgCode: pgCode(error) },
      "payment_events persist failed",
    );
    throw error;
  }
}

async function settleFetchedPayment(input: {
  provider: GatewayCode;
  payment: GatewayPayment;
  orderId: string;
  eventKey: string | null;
  lookupId: string;
  source: "webhook" | "return";
  environment: PaymentEnvironmentMode;
}): Promise<{ applied: boolean; reason: string; paymentStatus?: string }> {
  let pendingInventoryRecovery: { orderId: string; error: string } | null = null;

  const result = await db.transaction(async (tx) => {
    let duplicateEvent = false;
    if (input.eventKey) {
      const eventResult = await rememberPaymentEvent(tx, {
        provider: input.provider,
        eventKey: input.eventKey,
        orderId: input.orderId,
        lookupId: input.lookupId,
        rawStatus: input.payment.rawStatus,
        environment: input.environment,
      });
      duplicateEvent = eventResult === "duplicate_event";
    }
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, input.orderId)).for("update");
    if (!order) return { applied: false, reason: "order_not_found" };

    // Duplicate webhook/return: never re-capture; only recover inventory if needed.
    if (duplicateEvent) {
      if (needsInventoryCommitRecovery(order)) {
        pendingInventoryRecovery = {
          orderId: order.id,
          error: "duplicate_event_inventory_pending",
        };
        return {
          applied: false,
          reason: "duplicate_event_inventory_pending",
          paymentStatus: order.paymentStatus,
        };
      }
      return { applied: false, reason: "duplicate_event", paymentStatus: order.paymentStatus };
    }

    const [existing] = await tx
      .select()
      .from(orderPaymentsTable)
      .where(eq(orderPaymentsTable.orderId, order.id))
      .orderBy(desc(orderPaymentsTable.id))
      .limit(1);
    const methodProvider = gatewayCodeForMethod(order.paymentMethod);
    if (methodProvider !== input.provider && existing?.provider !== input.provider) {
      return { applied: false, reason: "provider_mismatch" };
    }

    assertMatchingOrderEnvironment({
      order,
      payment: existing,
      activeEnvironment: input.environment,
    });

    const referenced = input.payment.externalReference?.trim();
    if (referenced && referenced !== order.id) {
      logger.warn(
        {
          orderId: order.id,
          externalReference: referenced,
          provider: input.provider,
          stage: "settle_reference_mismatch",
        },
        "payment external reference mismatch ignored",
      );
      return { applied: false, reason: "reference_mismatch", paymentStatus: order.paymentStatus };
    }

    const outcome = decideGatewayOutcome({
      orderTotal: Number(order.total),
      paymentStatus: order.paymentStatus,
      payment: input.payment,
    });
    if (outcome.action === "ignore") {
      if (outcome.reason === "already_paid" && needsInventoryCommitRecovery(order)) {
        pendingInventoryRecovery = {
          orderId: order.id,
          error: "already_paid_inventory_pending",
        };
        return {
          applied: false,
          reason: "already_paid_inventory_pending",
          paymentStatus: "paid",
        };
      }
      if (
        outcome.reason === "amount" ||
        outcome.reason === "currency" ||
        outcome.reason === "missing_amount" ||
        outcome.reason === "missing_currency"
      ) {
        logger.warn(
          {
            orderId: order.id,
            provider: input.provider,
            environment: input.environment,
            reason: outcome.reason,
            paypalOrderId: input.payment.checkoutId,
            stage: "settle_ignored",
          },
          "payment gateway confirmation ignored",
        );
      }
      return { applied: false, reason: outcome.reason, paymentStatus: order.paymentStatus };
    }
    const now = new Date();
    let inventoryCommitError: string | null = null;
    let inventoryCommittedAt: Date | null = order.inventoryCommittedAt ?? null;

    if (outcome.action === "mark_paid") {
      // Persist the real capture first so a local inventory failure cannot hide money movement.
      await tx
        .update(ordersTable)
        .set({
          paymentStatus: "paid",
          status: order.status === "pending_payment" ? "paid" : order.status,
          amountPaid: outcome.amount,
          paidAt: now,
          paymentReference: input.payment.providerPaymentId,
          inventoryCommittedAt: order.inventoryCommittedAt ?? null,
        })
        .where(eq(ordersTable.id, order.id));

      if (!order.inventoryCommittedAt) {
        await tx.execute(sql`SAVEPOINT inventory_commit`);
        try {
          await commitOrderReservations(tx, order.id, null, { requireActiveHolds: true });
          inventoryCommittedAt = now;
          await tx
            .update(ordersTable)
            .set({ inventoryCommittedAt: now })
            .where(eq(ordersTable.id, order.id));
          await tx.execute(sql`RELEASE SAVEPOINT inventory_commit`);
        } catch (error) {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT inventory_commit`);
          inventoryCommittedAt = null;
          inventoryCommitError = error instanceof Error ? error.message.slice(0, 200) : "commit_failed";
          pendingInventoryRecovery = { orderId: order.id, error: inventoryCommitError };
          logger.error(
            {
              orderId: order.id,
              message: inventoryCommitError,
            },
            "inventory commit failed after captured payment; payment persisted; recovery scheduled",
          );
        }
      }
    } else if (outcome.action === "mark_failed") {
      await releaseOrderReservations(tx, order.id, "payment_failed");
      await tx
        .update(ordersTable)
        .set({ paymentStatus: "failed", paymentLinkUrl: null })
        .where(eq(ordersTable.id, order.id));
    } else if (outcome.action === "mark_processing") {
      await tx
        .update(ordersTable)
        .set({ paymentStatus: "processing" })
        .where(eq(ordersTable.id, order.id));
    } else if (outcome.action === "mark_refunded") {
      await tx
        .update(ordersTable)
        .set({ paymentStatus: "refunded" })
        .where(eq(ordersTable.id, order.id));
    }

    const nextStatus =
      outcome.action === "mark_paid"
        ? "paid"
        : outcome.action === "mark_failed"
          ? "failed"
          : outcome.action === "mark_refunded"
            ? "refunded"
            : "processing";
    const receivableCols =
      outcome.action === "mark_paid"
        ? receivableColumnsFromPayment(input.payment, "settle", now)
        : null;
    if (existing) {
      await tx
        .update(orderPaymentsTable)
        .set({
          provider: input.provider,
          environment: existing.environment ?? input.environment,
          status: nextStatus,
          providerPaymentId: input.payment.providerPaymentId,
          providerCheckoutId: input.payment.checkoutId || existing.providerCheckoutId,
          paidAt: outcome.action === "mark_paid" ? now : existing.paidAt,
          amount: outcome.action === "mark_paid" ? outcome.amount : existing.amount,
          ...(receivableCols
            ? {
                grossAmount: receivableCols.grossAmount,
                paypalFee: receivableCols.paypalFee,
                netAmount: receivableCols.netAmount,
                feeCurrency: receivableCols.feeCurrency,
                receivableBreakdown: receivableCols.receivableBreakdown,
                receivableSyncedAt: receivableCols.receivableSyncedAt,
                receivableSource: receivableCols.receivableSource,
              }
            : {}),
        })
        .where(eq(orderPaymentsTable.id, existing.id));
    } else {
      await tx.insert(orderPaymentsTable).values({
        orderId: order.id,
        method: order.paymentMethod ?? input.provider,
        provider: input.provider,
        environment: input.environment,
        amount: outcome.action === "mark_paid" ? outcome.amount : Number(order.total),
        currency: "MXN",
        status: nextStatus,
        providerPaymentId: input.payment.providerPaymentId,
        providerCheckoutId: input.payment.checkoutId || input.lookupId,
        paidAt: outcome.action === "mark_paid" ? now : null,
        ...(receivableCols
          ? {
              grossAmount: receivableCols.grossAmount,
              paypalFee: receivableCols.paypalFee,
              netAmount: receivableCols.netAmount,
              feeCurrency: receivableCols.feeCurrency,
              receivableBreakdown: receivableCols.receivableBreakdown,
              receivableSyncedAt: receivableCols.receivableSyncedAt,
              receivableSource: receivableCols.receivableSource,
            }
          : {}),
      });
    }
    if (input.eventKey) {
      try {
        await tx
          .update(paymentEventsTable)
          .set({
            orderId: order.id,
            outcome: outcome.action,
            payload: {
              lookupId: input.lookupId,
              rawStatus: input.payment.rawStatus,
              providerPaymentId: input.payment.providerPaymentId,
              environment: input.environment,
              inventoryCommitted: Boolean(inventoryCommittedAt),
              ...(inventoryCommitError ? { inventoryCommitError } : {}),
            },
          })
          .where(
            and(
              eq(paymentEventsTable.provider, input.provider),
              eq(paymentEventsTable.eventKey, input.eventKey),
            ),
          );
      } catch (error) {
        logger.warn({ orderId: order.id, pgCode: pgCode(error) }, "payment_events update failed");
      }
    }
    await safeAudit({
      tx,
      orderId: order.id,
      action: "PAYMENT_RECORDED",
      payload: {
        provider: input.provider,
        environment: input.environment,
        source: input.source,
        outcome: outcome.action,
        providerPaymentId: input.payment.providerPaymentId,
        paypalOrderId: input.payment.checkoutId,
        rawStatus: input.payment.rawStatus,
        inventoryCommitted: Boolean(inventoryCommittedAt),
        ...(inventoryCommitError ? { inventoryCommitError } : {}),
      },
    });
    logger.info(
      {
        orderId: order.id,
        provider: input.provider,
        environment: input.environment,
        outcome: outcome.action,
        paypalOrderId: input.payment.checkoutId,
        captureId: input.payment.providerPaymentId,
        inventoryCommitted: Boolean(inventoryCommittedAt),
        stage: "settle",
        source: input.source,
      },
      "payment gateway settled",
    );
    return { applied: true, reason: outcome.action, paymentStatus: nextStatus };
  });

  if (pendingInventoryRecovery) {
    // Prefer an immediate inventory-only attempt; durable job covers crashes/retries.
    const recovered = await recoverInventoryCommitForOrder(pendingInventoryRecovery.orderId).catch(
      () => ({ recovered: false, reason: pendingInventoryRecovery!.error }),
    );
    if (!recovered.recovered) {
      await scheduleInventoryCommitRecovery(
        pendingInventoryRecovery.orderId,
        recovered.reason || pendingInventoryRecovery.error,
      ).catch((error) => {
        logger.error(
          {
            orderId: pendingInventoryRecovery!.orderId,
            message: error instanceof Error ? error.message.slice(0, 200) : undefined,
          },
          "failed to schedule inventory commit recovery",
        );
      });
    }
  }

  return result;
}

export async function applyGatewayWebhook(input: {
  provider: GatewayCode;
  credentials: GatewayCredentials;
  request: GatewayWebhookRequest;
}): Promise<{ applied: boolean; reason: string }> {
  const credentials = enforceSandboxCredentials(input.credentials);
  const activeEnvironment: PaymentEnvironmentMode = credentials.sandbox ? "sandbox" : "live";
  const gateway = getPaymentGateway(input.provider);
  const verified = await gateway.verifyWebhook(credentials, input.request);
  if (!verified) {
    logger.warn(
      { provider: input.provider, environment: activeEnvironment, stage: "webhook_verify" },
      "payment webhook rejected",
    );
    throw new PaymentGatewayError("PAYMENT_WEBHOOK_INVALID", "Invalid payment webhook", 401);
  }
  const event = gateway.parseWebhook(input.request);
  if (event.kind === "ignored") return { applied: false, reason: "ignored" };
  const eventKey = webhookEventKey(input.provider, input.request);
  logger.info(
    {
      provider: input.provider,
      environment: activeEnvironment,
      lookupId: event.lookupId,
      eventKey,
      stage: "webhook_fetch",
    },
    "payment webhook accepted",
  );
  const payment = await gateway.fetchPayment(credentials, event.lookupId);
  const orderId = payment.externalReference ?? event.externalReference;
  if (!orderId) return { applied: false, reason: "missing_order" };
  return settleFetchedPayment({
    provider: input.provider,
    payment,
    orderId,
    eventKey,
    lookupId: event.lookupId,
    source: "webhook",
    environment: activeEnvironment,
  });
}

export async function reconcileGatewayPayment(input: {
  orderId: string;
  credentials: GatewayCredentials;
  checkoutId?: string | null;
  forceProvider?: GatewayCode;
}): Promise<{ applied: boolean; reason: string; paymentStatus: string }> {
  const credentials = enforceSandboxCredentials(input.credentials);
  const activeEnvironment: PaymentEnvironmentMode = credentials.sandbox ? "sandbox" : "live";
  const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, input.orderId));
  if (!order) throw new PaymentGatewayError("ORDER_NOT_FOUND", "Order not found", 404);
  const provider = input.forceProvider ?? gatewayCodeForMethod(order.paymentMethod);
  if (!provider || provider !== credentials.provider) {
    throw new PaymentGatewayError(
      "PAYMENT_METHOD_NOT_ONLINE",
      "This order does not use an online payment provider",
      400,
    );
  }
  if (order.paymentStatus === "paid") {
    if (needsInventoryCommitRecovery(order)) {
      const recovered = await recoverInventoryCommitForOrder(order.id);
      if (recovered.recovered) {
        return { applied: true, reason: "inventory_recovered", paymentStatus: "paid" };
      }
      await scheduleInventoryCommitRecovery(order.id, recovered.reason);
      return {
        applied: false,
        reason: "already_paid_inventory_pending",
        paymentStatus: "paid",
      };
    }
    return { applied: false, reason: "already_paid", paymentStatus: "paid" };
  }
  const [row] = await db
    .select()
    .from(orderPaymentsTable)
    .where(eq(orderPaymentsTable.orderId, order.id))
    .orderBy(desc(orderPaymentsTable.id))
    .limit(1);

  assertMatchingOrderEnvironment({
    order,
    payment: row,
    activeEnvironment,
  });

  const lookupId = row?.providerCheckoutId?.trim() || input.checkoutId?.trim() || "";
  if (!lookupId) {
    return { applied: false, reason: "missing_checkout", paymentStatus: order.paymentStatus };
  }
  logger.info(
    {
      orderId: order.id,
      provider,
      environment: activeEnvironment,
      paypalOrderId: lookupId,
      stage: "return_reconcile",
    },
    "payment return reconciling",
  );
  const payment = await getPaymentGateway(provider).fetchPayment(credentials, lookupId);
  const referenced = payment.externalReference?.trim();
  if (referenced && referenced !== order.id && payment.checkoutId !== lookupId) {
    logger.warn(
      { orderId: order.id, externalReference: payment.externalReference, stage: "return_reconcile" },
      "payment return reference mismatch",
    );
    return { applied: false, reason: "reference_mismatch", paymentStatus: order.paymentStatus };
  }
  const result = await settleFetchedPayment({
    provider,
    payment,
    orderId: order.id,
    eventKey: `return:${order.id}:${lookupId}`,
    lookupId,
    source: "return",
    environment: activeEnvironment,
  });
  return {
    applied: result.applied,
    reason: result.reason,
    paymentStatus: result.paymentStatus ?? order.paymentStatus,
  };
}
