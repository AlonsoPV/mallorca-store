import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import test from "node:test";
import { eq } from "drizzle-orm";
import {
  branchProductsTable,
  branchesTable,
  categoriesTable,
  db,
  inventoryAlertsTable,
  inventoryLedgerTable,
  inventoryReservationsTable,
  orderAuditLogsTable,
  orderPaymentsTable,
  ordersTable,
  paymentEventsTable,
  paymentMethodConfigsTable,
  paymentProviderSettingsTable,
  pool,
  productsTable,
  usersTable,
  type User,
} from "@workspace/db";
import {
  clearPayPalTokenCache,
  encryptSecret,
  setPaymentLinkMailer,
} from "../lib/payments/index.ts";
import apiRouter from "./index.ts";

const key = `ppiso-${Date.now()}-${process.pid}`;
const originalFetch = globalThis.fetch;
const prevEnv = { ...process.env };

let server: Server;
let baseUrl = "";
let branchId = 0;
let categoryId = 0;
let productId = 0;
let branchProductId = 0;
let adminUser: User;

type MockPayPalHandler = (
  url: string,
  init?: RequestInit,
) => { status: number; body: unknown };

let mockPayPalHandler: MockPayPalHandler = () => ({ status: 404, body: {} });
const capturedPayPalRequests: Array<{ method: string; url: string; headers: Record<string, string> }> = [];

function restoreEnv() {
  for (const k of Object.keys(process.env)) {
    if (!(k in prevEnv)) delete process.env[k];
  }
  Object.assign(process.env, prevEnv);
}

async function api(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const res = await originalFetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function createSeedOrder(overrides: Partial<typeof ordersTable.$inferInsert> = {}) {
  const orderId = overrides.id ?? crypto.randomUUID();
  const orderNumber = overrides.orderNumber ?? `PP-${orderId.slice(0, 8)}`;
  const guestAccessToken = overrides.guestAccessToken ?? `guest-${orderId}`;
  const start = new Date(Date.now() + 86_400_000);
  const end = new Date(start.getTime() + 1_800_000);
  const [order] = await db
    .insert(ordersTable)
    .values({
      id: orderId,
      orderNumber,
      guestAccessToken,
      branchId,
      orderSource: "STOREFRONT",
      status: "pending_payment",
      paymentStatus: "unpaid",
      paymentMethod: "PAYPAL",
      fulfillmentMethod: "delivery",
      scheduledStart: start,
      scheduledEnd: end,
      customerEmail: "cliente@example.invalid",
      customerName: "Cliente Prueba",
      customerPhone: "5551112233",
      deliveryAddress: "Calle Prueba 1",
      subtotal: 240,
      deliveryFee: 0,
      total: 240,
      ...overrides,
    })
    .returning();
  return order;
}

test.before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(baseUrl)) {
      return originalFetch(input, init);
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    capturedPayPalRequests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      url,
      headers,
    });
    const result = mockPayPalHandler(url, init);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const [category] = await db
    .insert(categoriesTable)
    .values({ name: `Cat ${key}`, slug: `cat-${key}`, active: true, sortOrder: 1 })
    .returning();
  categoryId = category.id;

  const [branch] = await db
    .insert(branchesTable)
    .values({
      name: `Branch ${key}`,
      slug: `branch-${key}`,
      shortName: "PPTest",
      address: "Av. Reforma 1",
      neighborhood: "Roma",
      city: "CDMX",
      state: "CDMX",
      postalCode: "06700",
      phone: "5550001122",
      email: `branch-${key}@example.invalid`,
      mapsUrl: "https://maps.example.invalid",
      active: true,
      status: "active",
    })
    .returning();
  branchId = branch.id;

  const [product] = await db
    .insert(productsTable)
    .values({
      sku: `SKU-${key}`,
      name: `Rosca ${key}`,
      slug: `rosca-${key}`,
      shortDescription: "test",
      description: "test",
      price: 240,
      categoryId,
      status: "active",
    })
    .returning();
  productId = product.id;

  const [bp] = await db
    .insert(branchProductsTable)
    .values({
      branchId,
      productId,
      available: true,
      inventory: 10,
    })
    .returning();
  branchProductId = bp.id;

  const [admin] = await db
    .insert(usersTable)
    .values({
      id: `usr_admin_${key}`,
      email: `admin-${key}@example.invalid`,
      firstName: "Admin",
      lastName: "Test",
      role: "admin",
    })
    .returning();
  adminUser = admin;

  const app: Express = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // Allow admin routes in integration test while leaving storefront/guest calls clean.
    if (req.headers["x-test-admin"] === "1") {
      req.localUser = adminUser;
      req.userId = adminUser.id;
    }
    next();
  });
  app.use("/api", apiRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no server address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  restoreEnv();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await db.delete(paymentEventsTable);
  await db.delete(orderAuditLogsTable);
  await db.delete(orderPaymentsTable);
  await db.delete(inventoryLedgerTable).where(eq(inventoryLedgerTable.branchProductId, branchProductId));
  await db.delete(inventoryAlertsTable).where(eq(inventoryAlertsTable.branchProductId, branchProductId));
  await db.delete(inventoryReservationsTable).where(eq(inventoryReservationsTable.branchProductId, branchProductId));
  await db.delete(ordersTable).where(eq(ordersTable.branchId, branchId));
  await db.delete(paymentProviderSettingsTable);
  await db.delete(paymentMethodConfigsTable);
  await db.delete(branchProductsTable).where(eq(branchProductsTable.id, branchProductId));
  await db.delete(productsTable).where(eq(productsTable.id, productId));
  await db.delete(branchesTable).where(eq(branchesTable.id, branchId));
  await db.delete(categoriesTable).where(eq(categoriesTable.id, categoryId));
  await db.delete(usersTable).where(eq(usersTable.id, adminUser.id));
  await pool.end();
});

test("env conflict and missing live env fail closed in production checkout & admin", async () => {
  clearPayPalTokenCache();
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_SECRETS_KEY = "unit-test-payment-secrets-key";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";
  process.env.STOREFRONT_PUBLIC_URL = "https://pasteleria-mallorca.mx";

  // Seed PAYPAL enabled=true in DB plus a legacy Sandbox provider row.
  await db
    .insert(paymentMethodConfigsTable)
    .values({
      code: "PAYPAL",
      name: "PayPal",
      provider: "PAYPAL",
      enabled: true,
      sortOrder: 25,
      allowPickup: true,
      allowDelivery: true,
      configurationStatus: "configured",
      customerLabel: "PayPal",
    })
    .onConflictDoUpdate({
      target: paymentMethodConfigsTable.code,
      set: { enabled: true, configurationStatus: "configured" },
    });

  await db
    .insert(paymentProviderSettingsTable)
    .values({
      provider: "PAYPAL",
      sandbox: true,
      publicKey: "legacy-sbx-client",
      accessTokenEncrypted: encryptSecret("legacy-sbx-secret"),
      webhookSecretEncrypted: encryptSecret("legacy-sbx-wh"),
    })
    .onConflictDoUpdate({
      target: paymentProviderSettingsTable.provider,
      set: {
        sandbox: true,
        publicKey: "legacy-sbx-client",
        accessTokenEncrypted: encryptSecret("legacy-sbx-secret"),
        webhookSecretEncrypted: encryptSecret("legacy-sbx-wh"),
      },
    });

  // Case 1: PAYPAL_ENVIRONMENT contradicts PAYMENT_ENVIRONMENT
  process.env.PAYMENT_ENVIRONMENT = "sandbox";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";

  const methodsConflict = await api(`/api/checkout/payment-methods?branchId=${branchId}&fulfillmentMethod=delivery`);
  assert.equal(methodsConflict.status, 200);
  assert.equal(methodsConflict.body.some((m: any) => m.code === "PAYPAL"), false);

  const adminProviderConflict = await api("/api/admin/payment-providers/PAYPAL", {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(adminProviderConflict.status, 200);
  assert.equal(adminProviderConflict.body.environment, "conflict");
  assert.equal(adminProviderConflict.body.configured, false);
  assert.match(adminProviderConflict.body.conflict, /PAYMENT_CONFIG_CONFLICT/);

  const order = await createSeedOrder();
  const startConflict = await api(`/api/orders/${order.id}/payment`, {
    method: "POST",
    body: JSON.stringify({ guestAccessToken: order.guestAccessToken }),
  });
  assert.equal(startConflict.status, 503);
  assert.equal(startConflict.body.code, "PAYMENT_CONFIG_CONFLICT");

  // Case 2: Resolve conflict to live; Replit Secrets beats legacy DB Sandbox row atomically
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  const adminProviderLive = await api("/api/admin/payment-providers/PAYPAL", {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(adminProviderLive.status, 200);
  assert.equal(adminProviderLive.body.environment, "live");
  assert.equal(adminProviderLive.body.sandbox, false);
  assert.equal(adminProviderLive.body.effectiveSource, "replit_secrets");
  assert.equal(adminProviderLive.body.legacyDbSettingsIgnored, true);
  assert.equal(adminProviderLive.body.legacyDbSandbox, true);

  // Admin PUT blocked while Replit Secrets manage PayPal
  const putBlocked = await api("/api/admin/payment-providers/PAYPAL", {
    method: "PUT",
    headers: { "x-test-admin": "1" },
    body: JSON.stringify({ sandbox: true, publicKey: "hijack" }),
  });
  assert.equal(putBlocked.status, 409);
  assert.equal(putBlocked.body.code, "PAYMENT_SECRETS_MANAGED_BY_ENV");

  // Checkout methods now expose PayPal cleanly
  const methodsReady = await api(`/api/checkout/payment-methods?branchId=${branchId}&fulfillmentMethod=delivery`);
  assert.equal(methodsReady.status, 200);
  assert.equal(methodsReady.body.some((m: any) => m.code === "PAYPAL"), true);
});

test("PayPal Live flow: atomic secrets, public URLs, capture, webhook idempotency & no double inventory deduction", async () => {
  clearPayPalTokenCache();
  capturedPayPalRequests.length = 0;
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";
  process.env.STOREFRONT_PUBLIC_URL = "https://pasteleria-mallorca.mx";

  // Verify non-financial OAuth check calls ONLY /v1/oauth2/token on api-m.paypal.com
  mockPayPalHandler = (url) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    return { status: 404, body: {} };
  };
  const verified = await api("/api/admin/payment-providers/PAYPAL/verify", {
    method: "POST",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.ok, true);
  assert.equal(verified.body.host, "https://api-m.paypal.com");
  assert.equal(capturedPayPalRequests.length, 1);
  assert.equal(capturedPayPalRequests[0].url, "https://api-m.paypal.com/v1/oauth2/token");

  // Clean legacy DB row via DELETE
  const cleared = await api("/api/admin/payment-providers/PAYPAL", {
    method: "DELETE",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.legacyDbSettingsIgnored, false);
  assert.equal(cleared.body.effectiveSource, "replit_secrets");

  // Create order + active inventory reservation (quantity 2)
  const order = await createSeedOrder();
  await db.insert(inventoryReservationsTable).values({
    orderId: order.id,
    branchProductId,
    quantity: 2,
    status: "active",
    consumedPhysical: false,
    expiresAt: new Date(Date.now() + 3_600_000),
  });

  // Start Live checkout
  mockPayPalHandler = (url, init) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders" && (init?.method ?? "GET") === "POST") {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      assert.match(
        payload.payment_source.paypal.experience_context.return_url,
        /^https:\/\/pasteleria-mallorca\.mx\/pedido\//,
      );
      return {
        status: 201,
        body: {
          id: "LIVE-ORD-100",
          status: "CREATED",
          links: [{ rel: "payer-action", href: "https://www.paypal.com/checkoutnow?token=LIVE-ORD-100" }],
        },
      };
    }
    return { status: 404, body: {} };
  };

  const started = await api(`/api/orders/${order.id}/payment`, {
    method: "POST",
    body: JSON.stringify({ guestAccessToken: order.guestAccessToken }),
  });
  assert.equal(started.status, 200);
  assert.equal(started.body.redirectUrl, "https://www.paypal.com/checkoutnow?token=LIVE-ORD-100");

  const [paymentRow] = await db
    .select()
    .from(orderPaymentsTable)
    .where(eq(orderPaymentsTable.orderId, order.id));
  assert.equal(paymentRow.environment, "live");

  const adminOrderAfterStart = await api(`/api/admin/orders/${order.id}`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(adminOrderAfterStart.status, 200);
  assert.equal(adminOrderAfterStart.body.paymentEnvironment, "live");
  assert.equal(adminOrderAfterStart.body.paymentLinkIsSandbox, false);

  // Reject sandbox cert_url on webhook in Live mode
  const sandboxWebhook = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: {
      "paypal-transmission-id": "tx-sbx-cert",
      "paypal-transmission-time": "2026-12-07T12:00:00Z",
      "paypal-transmission-sig": "sig",
      "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT",
      "paypal-auth-algo": "SHA256withRSA",
    },
    body: JSON.stringify({ event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: "CAP1" } }),
  });
  assert.equal(sandboxWebhook.status, 401);

  // Live webhook captures & commits inventory once; duplicate webhook is ignored cleanly
  mockPayPalHandler = (url) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url === "https://api-m.paypal.com/v1/notifications/verify-webhook-signature") {
      return { status: 200, body: { verification_status: "SUCCESS" } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-ORD-100") {
      return {
        status: 200,
        body: {
          id: "LIVE-ORD-100",
          status: "COMPLETED",
          purchase_units: [
            {
              custom_id: order.id,
              payments: {
                captures: [
                  {
                    id: "CAP-LIVE-100",
                    status: "COMPLETED",
                    custom_id: order.id,
                    amount: { currency_code: "MXN", value: "240.00" },
                  },
                ],
              },
            },
          ],
        },
      };
    }
    return { status: 404, body: {} };
  };

  const webhookPayload = {
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: {
      id: "CAP-LIVE-100",
      custom_id: order.id,
      supplementary_data: { related_ids: { order_id: "LIVE-ORD-100" } },
    },
  };
  const webhookHeaders = {
    "paypal-transmission-id": "tx-live-1",
    "paypal-transmission-time": "2026-12-07T12:00:00Z",
    "paypal-transmission-sig": "sig-ok",
    "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-LIVE",
    "paypal-auth-algo": "SHA256withRSA",
  };

  const firstWebhook = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: webhookHeaders,
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(firstWebhook.status, 200);
  assert.equal(firstWebhook.body.applied, true);

  const duplicateWebhook = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: webhookHeaders,
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(duplicateWebhook.status, 200);
  assert.equal(duplicateWebhook.body.applied, false);
  assert.equal(duplicateWebhook.body.reason, "duplicate_event");

  const [bpAfter] = await db
    .select()
    .from(branchProductsTable)
    .where(eq(branchProductsTable.id, branchProductId));
  assert.equal(bpAfter.inventory, 8); // 10 - 2 deducted exactly once
});

test("Historical Sandbox orders cannot be reused or reconciled in Live and are labeled in Admin/Guest API", async () => {
  clearPayPalTokenCache();
  capturedPayPalRequests.length = 0;
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";
  process.env.STOREFRONT_PUBLIC_URL = "https://pasteleria-mallorca.mx";

  const historicalOrder = await createSeedOrder({
    paymentStatus: "processing",
    paymentLinkUrl: "https://www.sandbox.paypal.com/checkoutnow?token=HIST-SBX-77",
  });
  await db.insert(orderPaymentsTable).values({
    orderId: historicalOrder.id,
    method: "PAYPAL",
    provider: "PAYPAL",
    amount: 240,
    currency: "MXN",
    status: "processing",
    providerCheckoutId: "HIST-SBX-77",
    environment: null, // simulates pre-migration-012 legacy row
  });

  const adminDetail = await api(`/api/admin/orders/${historicalOrder.id}`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(adminDetail.status, 200);
  assert.equal(adminDetail.body.paymentLinkIsSandbox, true);
  assert.equal(adminDetail.body.paymentEnvironment, "sandbox");
  assert.equal(
    adminDetail.body.paymentLinkUrl,
    "https://www.sandbox.paypal.com/checkoutnow?token=HIST-SBX-77",
  );

  const guestDetail = await api(`/api/guest/orders/${historicalOrder.id}/${historicalOrder.guestAccessToken}`);
  assert.equal(guestDetail.status, 200);
  assert.equal(guestDetail.body.paymentLinkIsSandbox, true);
  assert.equal(guestDetail.body.paymentEnvironment, "sandbox");

  const startRejected = await api(`/api/orders/${historicalOrder.id}/payment`, {
    method: "POST",
    body: JSON.stringify({ guestAccessToken: historicalOrder.guestAccessToken }),
  });
  assert.equal(startRejected.status, 409);
  assert.equal(startRejected.body.code, "PAYMENT_ENVIRONMENT_MISMATCH");

  const syncRejected = await api(
    `/api/guest/orders/${historicalOrder.id}/${historicalOrder.guestAccessToken}/payment/sync`,
    {
      method: "POST",
      body: JSON.stringify({ providerCheckoutId: "HIST-SBX-77" }),
    },
  );
  assert.equal(syncRejected.status, 409);
  assert.equal(syncRejected.body.code, "PAYMENT_ENVIRONMENT_MISMATCH");
  // Zero calls should have hit PayPal Live API for the historical Sandbox order
  assert.equal(capturedPayPalRequests.length, 0);

  const preview = await api(`/api/admin/orders/${historicalOrder.id}/payment-link`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.allowSend, true);
  assert.equal(preview.body.reuseSandboxLink, false);
  assert.match(preview.body.preview.html, /\/pagar\//);
  assert.doesNotMatch(preview.body.preview.html, /sandbox\.paypal\.com/);
  assert.equal(capturedPayPalRequests.length, 0);

  const legacyGenerate = await api(`/api/admin/orders/${historicalOrder.id}/payment-link`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(legacyGenerate.status, 409);
  assert.equal(legacyGenerate.body.code, "PAYMENT_LINK_CONFIRM_REQUIRED");
  const [unchanged] = await db.select().from(ordersTable).where(eq(ordersTable.id, historicalOrder.id));
  assert.equal(unchanged.paymentMethod, "PAYPAL");
  assert.equal(unchanged.paymentLinkUrl, "https://www.sandbox.paypal.com/checkoutnow?token=HIST-SBX-77");

  const sent: Array<{ html?: string; to?: string | string[] }> = [];
  setPaymentLinkMailer(async (payload) => {
    sent.push(payload);
    return "mock-id";
  });
  const sentLink = await api(`/api/admin/orders/${historicalOrder.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: JSON.stringify({}),
  });
  setPaymentLinkMailer(null);
  assert.equal(sentLink.status, 200);
  assert.equal(sent.length, 1);
  assert.match(String(sent[0]?.html), /https:\/\/pasteleria-mallorca\.mx\/pagar\/[a-f0-9]{48}/);
  assert.doesNotMatch(String(sent[0]?.html), /sandbox\.paypal\.com/);
  const [afterSend] = await db.select().from(ordersTable).where(eq(ordersTable.id, historicalOrder.id));
  assert.equal(afterSend.paymentMethod, "PAYPAL");
  assert.equal(afterSend.paymentLinkUrl, "https://www.sandbox.paypal.com/checkoutnow?token=HIST-SBX-77");
  assert.equal(capturedPayPalRequests.length, 0);

  process.env.STOREFRONT_PUBLIC_URL = "http://localhost:5173";
  const blockedLocalhostLink = await api(`/api/admin/orders/${historicalOrder.id}/payment-link`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(blockedLocalhostLink.status, 503);
  assert.equal(blockedLocalhostLink.body.code, "PUBLIC_URL_INVALID");
});

test("captured PayPal payment persists when inventory commit fails and recovers without recapture", async () => {
  clearPayPalTokenCache();
  capturedPayPalRequests.length = 0;
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";
  process.env.STOREFRONT_PUBLIC_URL = "https://pasteleria-mallorca.mx";

  const { processInventoryCommitJobs } = await import("../lib/inventory-commit-recovery.ts");

  const order = await createSeedOrder();
  await db.insert(inventoryReservationsTable).values({
    orderId: order.id,
    branchProductId,
    quantity: 2,
    status: "active",
    consumedPhysical: false,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  // Force OUT_OF_STOCK on commit while keeping the active hold.
  await db
    .update(branchProductsTable)
    .set({ inventory: 0 })
    .where(eq(branchProductsTable.id, branchProductId));

  mockPayPalHandler = (url) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url === "https://api-m.paypal.com/v1/notifications/verify-webhook-signature") {
      return { status: 200, body: { verification_status: "SUCCESS" } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-FAIL-INV") {
      return {
        status: 200,
        body: {
          id: "LIVE-FAIL-INV",
          status: "COMPLETED",
          purchase_units: [
            {
              custom_id: order.id,
              payments: {
                captures: [
                  {
                    id: "CAP-FAIL-INV",
                    status: "COMPLETED",
                    custom_id: order.id,
                    amount: { currency_code: "MXN", value: "240.00" },
                  },
                ],
              },
            },
          ],
        },
      };
    }
    return { status: 404, body: {} };
  };

  await db.insert(orderPaymentsTable).values({
    orderId: order.id,
    method: "PAYPAL",
    provider: "PAYPAL",
    amount: 240,
    currency: "MXN",
    status: "processing",
    providerCheckoutId: "LIVE-FAIL-INV",
    environment: "live",
  });

  const webhook = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: {
      "paypal-transmission-id": `tx-fail-inv-${order.id}`,
      "paypal-transmission-time": "2026-12-08T12:00:00Z",
      "paypal-transmission-sig": "sig-ok",
      "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-LIVE",
      "paypal-auth-algo": "SHA256withRSA",
    },
    body: JSON.stringify({
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: {
        id: "CAP-FAIL-INV",
        custom_id: order.id,
        supplementary_data: { related_ids: { order_id: "LIVE-FAIL-INV" } },
      },
    }),
  });
  assert.equal(webhook.status, 200);
  assert.equal(webhook.body.applied, true);

  const [paidOrder] = await db.select().from(ordersTable).where(eq(ordersTable.id, order.id));
  assert.equal(paidOrder.paymentStatus, "paid");
  assert.equal(paidOrder.amountPaid, 240);
  assert.equal(paidOrder.paymentReference, "CAP-FAIL-INV");
  assert.equal(paidOrder.inventoryCommittedAt, null);

  const blocked = await api(`/api/admin/orders/${order.id}`, {
    method: "PATCH",
    headers: { "x-test-admin": "1" },
    body: JSON.stringify({ status: "preparing" }),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "INVENTORY_RECONCILIATION_REQUIRED");

  // Restore stock and recover via durable worker (no new PayPal capture).
  await db
    .update(branchProductsTable)
    .set({ inventory: 10 })
    .where(eq(branchProductsTable.id, branchProductId));
  const captureCallsBefore = capturedPayPalRequests.filter((r) =>
    r.url.includes("/capture"),
  ).length;
  await processInventoryCommitJobs();
  const captureCallsAfter = capturedPayPalRequests.filter((r) =>
    r.url.includes("/capture"),
  ).length;
  assert.equal(captureCallsAfter, captureCallsBefore);

  const [recovered] = await db.select().from(ordersTable).where(eq(ordersTable.id, order.id));
  assert.ok(recovered.inventoryCommittedAt);
  const [bp] = await db
    .select()
    .from(branchProductsTable)
    .where(eq(branchProductsTable.id, branchProductId));
  assert.equal(bp.inventory, 8);
});

test("paypal-inspect is capture-safe GET only", async () => {
  clearPayPalTokenCache();
  capturedPayPalRequests.length = 0;
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";

  const order = await createSeedOrder({ paymentStatus: "processing" });
  await db.insert(orderPaymentsTable).values({
    orderId: order.id,
    method: "PAYPAL",
    provider: "PAYPAL",
    amount: 240,
    currency: "MXN",
    status: "processing",
    providerCheckoutId: "LIVE-INSPECT-1",
    environment: "live",
  });

  mockPayPalHandler = (url, init) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (
      url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-INSPECT-1" &&
      (init?.method ?? "GET").toUpperCase() === "GET"
    ) {
      return {
        status: 200,
        body: {
          id: "LIVE-INSPECT-1",
          status: "APPROVED",
          intent: "CAPTURE",
          purchase_units: [
            {
              custom_id: order.id,
              amount: { currency_code: "MXN", value: "240.00" },
            },
          ],
        },
      };
    }
    return { status: 404, body: {} };
  };

  const inspect = await api(`/api/admin/orders/${order.id}/paypal-inspect`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(inspect.status, 200);
  assert.equal(inspect.body.readOnly, true);
  assert.equal(inspect.body.captured, false);
  assert.equal(inspect.body.status, "APPROVED");
  assert.equal(inspect.body.checkoutId, "LIVE-INSPECT-1");
  assert.equal(
    capturedPayPalRequests.some((r) => r.url.includes("/capture")),
    false,
  );
  assert.equal(
    capturedPayPalRequests.some(
      (r) =>
        r.method === "GET" &&
        r.url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-INSPECT-1",
    ),
    true,
  );
});
