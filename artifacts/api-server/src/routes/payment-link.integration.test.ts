import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import test from "node:test";
import { eq } from "drizzle-orm";
import {
  branchesTable,
  categoriesTable,
  db,
  orderAuditLogsTable,
  orderPaymentsTable,
  ordersTable,
  paymentEventsTable,
  paymentLinkInviteJobsTable,
  paymentLinkNotificationsTable,
  paymentLinkTokensTable,
  paymentMethodConfigsTable,
  pool,
  productsTable,
  usersTable,
  type User,
} from "@workspace/db";
import {
  enqueuePaymentLinkAutoInvite,
  generatePaymentLinkToken,
  hashPaymentLinkToken,
  processPaymentLinkInviteJobs,
  setPaymentLinkMailer,
  updatePaymentNotificationSettings,
} from "../lib/payments/index.ts";
import apiRouter from "./index.ts";

const key = `plink-${Date.now()}-${process.pid}`;
const originalFetch = globalThis.fetch;
const prevEnv = { ...process.env };

let server: Server;
let baseUrl = "";
let branchId = 0;
let categoryId = 0;
let productId = 0;
let adminUser: User;
const sentMail: Array<{ html?: string; to?: unknown; subject?: string }> = [];
let mailShouldFail = false;

type MockPayPalHandler = (url: string, init?: RequestInit) => { status: number; body: unknown };
let mockPayPalHandler: MockPayPalHandler = () => ({ status: 404, body: {} });

function restoreEnv() {
  for (const k of Object.keys(process.env)) {
    if (!(k in prevEnv)) delete process.env[k];
  }
  Object.assign(process.env, prevEnv);
}

function liveEnv() {
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ENVIRONMENT = "live";
  process.env.PAYPAL_ENVIRONMENT = "live";
  process.env.PAYPAL_CLIENT_ID = "live-client";
  process.env.PAYPAL_CLIENT_SECRET = "live-secret";
  process.env.PAYPAL_WEBHOOK_ID = "WH-LIVE";
  process.env.PAYMENT_SECRETS_KEY = "0123456789abcdef0123456789abcdef";
  process.env.PUBLIC_APP_URL = "https://pasteleria-mallorca.mx";
  process.env.STOREFRONT_PUBLIC_URL = "https://pasteleria-mallorca.mx";
}

async function api(path: string, init: RequestInit = {}) {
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
  const [order] = await db
    .insert(ordersTable)
    .values({
      id: orderId,
      orderNumber: overrides.orderNumber ?? `PL-${orderId.slice(0, 8)}`,
      guestAccessToken: overrides.guestAccessToken ?? `guest-${orderId}`,
      branchId,
      orderSource: "STOREFRONT",
      status: "pending_payment",
      paymentStatus: "unpaid",
      paymentMethod: "PAYPAL",
      fulfillmentMethod: "pickup",
      scheduledStart: new Date(Date.now() + 86_400_000),
      scheduledEnd: new Date(Date.now() + 86_400_000 + 1_800_000),
      customerEmail: "cliente@example.invalid",
      customerName: "Cliente Prueba",
      customerPhone: "5551112233",
      subtotal: 240,
      deliveryFee: 0,
      total: 240,
      ...overrides,
    })
    .returning();
  return order;
}

function tokenFromHtml(html: string | undefined) {
  const match = String(html || "").match(/\/pagar\/([a-f0-9]{48})/i);
  assert.ok(match, "expected recovery token in email html");
  return match[1];
}

test.before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(baseUrl)) return originalFetch(input, init);
    const result = mockPayPalHandler(url, init);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  setPaymentLinkMailer(async (payload) => {
    if (mailShouldFail) throw new Error("EMAIL_PROVIDER_SMTP");
    sentMail.push(payload);
    return "mock-mail-id";
  });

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
      shortName: "PLTest",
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

  const app: Express = express();
  app.use(express.json());
  app.use((req, _res, next) => {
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
  setPaymentLinkMailer(null);
  globalThis.fetch = originalFetch;
  restoreEnv();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await db.delete(paymentEventsTable);
  await db.delete(orderAuditLogsTable);
  await db.delete(paymentLinkNotificationsTable);
  await db.delete(paymentLinkInviteJobsTable);
  await db.delete(paymentLinkTokensTable);
  await db.delete(orderPaymentsTable);
  await db.delete(ordersTable).where(eq(ordersTable.branchId, branchId));
  await db.delete(productsTable).where(eq(productsTable.id, productId));
  await db.delete(branchesTable).where(eq(branchesTable.id, branchId));
  await db.delete(categoriesTable).where(eq(categoriesTable.id, categoryId));
  await db.delete(usersTable).where(eq(usersTable.id, adminUser.id));
  await updatePaymentNotificationSettings({ autoInviteEnabled: false, autoInviteDelaySeconds: 120 });
  await pool.end();
});

test("unpaid eligible order previews and sends a one-time recovery email without PayPal create", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = false;
  let createdCheckout = false;
  mockPayPalHandler = (url, init) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders" && (init?.method ?? "GET") === "POST") {
      createdCheckout = true;
      const payload = JSON.parse(String(init?.body ?? "{}"));
      assert.match(
        payload.payment_source.paypal.experience_context.return_url,
        /^https:\/\/pasteleria-mallorca\.mx\/pagar\//,
      );
      return {
        status: 201,
        body: {
          id: "LIVE-REC-1",
          status: "CREATED",
          links: [{ rel: "payer-action", href: "https://www.paypal.com/checkoutnow?token=LIVE-REC-1" }],
        },
      };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-REC-1") {
      return { status: 200, body: { id: "LIVE-REC-1", status: "CREATED" } };
    }
    return { status: 404, body: {} };
  };
  const order = await createSeedOrder();
  const preview = await api(`/api/admin/orders/${order.id}/payment-link`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.allowSend, true);
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: JSON.stringify({}),
  });
  assert.equal(send.status, 200);
  assert.equal(sentMail.length, 1);
  assert.equal(createdCheckout, false);
  const token = tokenFromHtml(sentMail[0]?.html);
  const view = await api(`/api/pay/${token}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.status, "ready");
  const checkout = await api(`/api/pay/${token}/checkout`, { method: "POST", body: "{}" });
  assert.equal(checkout.status, 200);
  assert.equal(checkout.body.redirectUrl, "https://www.paypal.com/checkoutnow?token=LIVE-REC-1");
  assert.equal(createdCheckout, true);
  const [updated] = await db.select().from(ordersTable).where(eq(ordersTable.id, order.id));
  assert.equal(updated.paymentMethod, "PAYPAL");
});

test("paid orders cannot send a payment link", async () => {
  liveEnv();
  sentMail.length = 0;
  const order = await createSeedOrder({ paymentStatus: "paid", status: "paid" });
  const preview = await api(`/api/admin/orders/${order.id}/payment-link`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(preview.body.allowSend, false);
  assert.equal(preview.body.code, "paid");
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  assert.equal(send.status, 409);
  assert.equal(send.body.code, "PAID");
  assert.equal(sentMail.length, 0);
});

test("unknown live capture requires reconciliation and does not send", async () => {
  liveEnv();
  sentMail.length = 0;
  mockPayPalHandler = (url) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url.includes("/v2/checkout/orders/LIVE-UNK-1")) {
      return { status: 200, body: { id: "LIVE-UNK-1", status: "WEIRD" } };
    }
    return { status: 404, body: {} };
  };
  const order = await createSeedOrder({ paymentStatus: "processing" });
  await db.insert(orderPaymentsTable).values({
    orderId: order.id,
    method: "PAYPAL",
    provider: "PAYPAL",
    amount: 240,
    currency: "MXN",
    status: "processing",
    providerCheckoutId: "LIVE-UNK-1",
    environment: "live",
  });
  const preview = await api(`/api/admin/orders/${order.id}/payment-link`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(preview.body.allowSend, false);
  assert.equal(preview.body.code, "requires_reconciliation");
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  assert.equal(send.status, 409);
  assert.equal(send.body.code, "REQUIRES_RECONCILIATION");
  assert.equal(sentMail.length, 0);
});

test("sandbox PAYMENT_ENVIRONMENT keeps the send button off", async () => {
  liveEnv();
  process.env.PAYMENT_ENVIRONMENT = "sandbox";
  process.env.PAYPAL_ENVIRONMENT = "sandbox";
  sentMail.length = 0;
  const order = await createSeedOrder();
  const preview = await api(`/api/admin/orders/${order.id}/payment-link`, {
    headers: { "x-test-admin": "1" },
  });
  assert.equal(preview.body.allowSend, false);
  assert.equal(preview.body.code, "live_not_ready");
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  assert.equal(send.status, 503);
  assert.equal(send.body.code, "LIVE_NOT_READY");
  assert.equal(sentMail.length, 0);
});

test("expired and used tokens do not create a checkout", async () => {
  liveEnv();
  const order = await createSeedOrder();
  const expired = generatePaymentLinkToken();
  await db.insert(paymentLinkTokensTable).values({
    orderId: order.id,
    tokenHash: hashPaymentLinkToken(expired),
    amount: 240,
    currency: "MXN",
    provider: "PAYPAL",
    expiresAt: new Date(Date.now() - 60_000),
  });
  const expiredView = await api(`/api/pay/${expired}`);
  assert.equal(expiredView.body.status, "expired");
  const expiredCheckout = await api(`/api/pay/${expired}/checkout`, { method: "POST", body: "{}" });
  assert.equal(expiredCheckout.status, 409);

  const used = generatePaymentLinkToken();
  await db.insert(paymentLinkTokensTable).values({
    orderId: order.id,
    tokenHash: hashPaymentLinkToken(used),
    amount: 240,
    currency: "MXN",
    provider: "PAYPAL",
    expiresAt: new Date(Date.now() + 86_400_000),
    usedAt: new Date(),
  });
  const usedView = await api(`/api/pay/${used}`);
  assert.equal(usedView.body.status, "used");
  const usedCheckout = await api(`/api/pay/${used}/checkout`, { method: "POST", body: "{}" });
  assert.equal(usedCheckout.status, 409);
});

test("double send from the same admin only queues one email", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = false;
  const order = await createSeedOrder();
  const [first, second] = await Promise.all([
    api(`/api/admin/orders/${order.id}/payment-link/send`, {
      method: "POST",
      headers: { "x-test-admin": "1" },
      body: "{}",
    }),
    api(`/api/admin/orders/${order.id}/payment-link/send`, {
      method: "POST",
      headers: { "x-test-admin": "1" },
      body: "{}",
    }),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(sentMail.length, 1);
});

test("SMTP failure revokes the token and writes a failed audit", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = true;
  const order = await createSeedOrder();
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  mailShouldFail = false;
  assert.equal(send.status, 503);
  assert.equal(send.body.code, "PAYMENT_LINK_EMAIL_FAILED");
  assert.equal(sentMail.length, 0);
  const tokens = await db
    .select()
    .from(paymentLinkTokensTable)
    .where(eq(paymentLinkTokensTable.orderId, order.id));
  assert.ok(tokens.every((row) => row.revokedAt != null));
  const audits = await db
    .select()
    .from(orderAuditLogsTable)
    .where(eq(orderAuditLogsTable.orderId, order.id));
  assert.ok(audits.some((row) => row.action === "PAYMENT_LINK_EMAIL_FAILED"));
});

test("copy reuses the same active token and send keeps that hash", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = false;
  const order = await createSeedOrder();
  const first = await api(`/api/admin/orders/${order.id}/payment-link/copy`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(first.status, 200);
  assert.match(first.body.url, /^https:\/\/pasteleria-mallorca\.mx\/pagar\/[a-f0-9]{48}$/);
  const second = await api(`/api/admin/orders/${order.id}/payment-link/copy`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.tokenId, first.body.tokenId);
  assert.equal(second.body.url, first.body.url);
  assert.equal(second.body.reused, true);
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  assert.equal(send.status, 200);
  assert.equal(send.body.tokenId, first.body.tokenId);
  const token = tokenFromHtml(sentMail.at(-1)?.html);
  assert.equal(`${process.env.STOREFRONT_PUBLIC_URL}/pagar/${token}`, first.body.url);
  const notifications = await db
    .select()
    .from(paymentLinkNotificationsTable)
    .where(eq(paymentLinkNotificationsTable.orderId, order.id));
  assert.ok(notifications.some((row) => row.type === "copied" && row.status === "accepted"));
  assert.ok(notifications.some((row) => row.type === "manual_email" && row.status === "accepted"));
});

test("amount mismatch on active token blocks public inspect", async () => {
  liveEnv();
  const order = await createSeedOrder();
  const token = generatePaymentLinkToken();
  await db.insert(paymentLinkTokensTable).values({
    orderId: order.id,
    tokenHash: hashPaymentLinkToken(token),
    tokenCiphertext: null,
    amount: 999,
    currency: "MXN",
    provider: "PAYPAL",
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const view = await api(`/api/pay/${token}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.status, "blocked");
  assert.equal(view.body.code, "REQUIRES_RECONCILIATION");
  const checkout = await api(`/api/pay/${token}/checkout`, { method: "POST", body: "{}" });
  assert.equal(checkout.status, 409);
  assert.equal(checkout.body.code, "REQUIRES_RECONCILIATION");
});

test("auto-invite stays off by default and sends once when enabled", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = false;
  await updatePaymentNotificationSettings({ autoInviteEnabled: false, autoInviteDelaySeconds: 30 });
  const offOrder = await createSeedOrder({ orderNumber: `PL-OFF-${Date.now()}` });
  await enqueuePaymentLinkAutoInvite(offOrder.id);
  await processPaymentLinkInviteJobs();
  assert.equal(sentMail.length, 0);

  await updatePaymentNotificationSettings({ autoInviteEnabled: true, autoInviteDelaySeconds: 30 });
  await pool.query(
    `UPDATE payment_notification_settings SET auto_invite_delay_seconds = 0 WHERE id = 1`,
  );
  const onOrder = await createSeedOrder({ orderNumber: `PL-ON-${Date.now()}` });
  await enqueuePaymentLinkAutoInvite(onOrder.id);
  await enqueuePaymentLinkAutoInvite(onOrder.id);
  await pool.query(
    `UPDATE payment_link_invite_jobs SET next_attempt_at = now() - interval '1 second' WHERE order_id = $1`,
    [onOrder.id],
  );
  await processPaymentLinkInviteJobs();
  assert.equal(sentMail.length, 1);
  assert.match(String(sentMail[0]?.subject || ""), /Completa el pago de tu pedido/);
  const jobs = await db
    .select()
    .from(paymentLinkInviteJobsTable)
    .where(eq(paymentLinkInviteJobsTable.orderId, onOrder.id));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.status, "sent");
  await updatePaymentNotificationSettings({ autoInviteEnabled: false, autoInviteDelaySeconds: 120 });
});

test("SMTP failure records failed notification without marking as sent", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = true;
  const order = await createSeedOrder({ orderNumber: `PL-SMTP-${Date.now()}` });
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  mailShouldFail = false;
  assert.equal(send.status, 503);
  const notifications = await db
    .select()
    .from(paymentLinkNotificationsTable)
    .where(eq(paymentLinkNotificationsTable.orderId, order.id));
  assert.ok(notifications.some((row) => row.type === "manual_email" && row.status === "failed"));
  assert.ok(!notifications.some((row) => row.type === "manual_email" && row.status === "accepted"));
});

test("recovery checkout webhook duplicate is ignored and matching capture marks paid", async () => {
  liveEnv();
  sentMail.length = 0;
  mailShouldFail = false;
  const order = await createSeedOrder();
  mockPayPalHandler = (url, init) => {
    if (url === "https://api-m.paypal.com/v1/oauth2/token") {
      return { status: 200, body: { access_token: "live-tok", expires_in: 3600 } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders" && (init?.method ?? "GET") === "POST") {
      return {
        status: 201,
        body: {
          id: "LIVE-REC-WH",
          status: "CREATED",
          links: [{ rel: "payer-action", href: "https://www.paypal.com/checkoutnow?token=LIVE-REC-WH" }],
        },
      };
    }
    if (url === "https://api-m.paypal.com/v1/notifications/verify-webhook-signature") {
      return { status: 200, body: { verification_status: "SUCCESS" } };
    }
    if (url === "https://api-m.paypal.com/v2/checkout/orders/LIVE-REC-WH") {
      return {
        status: 200,
        body: {
          id: "LIVE-REC-WH",
          status: "COMPLETED",
          purchase_units: [
            {
              custom_id: order.id,
              payments: {
                captures: [
                  {
                    id: "CAP-REC-1",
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
  const send = await api(`/api/admin/orders/${order.id}/payment-link/send`, {
    method: "POST",
    headers: { "x-test-admin": "1" },
    body: "{}",
  });
  assert.equal(send.status, 200);
  const token = tokenFromHtml(sentMail.at(-1)?.html);
  const checkout = await api(`/api/pay/${token}/checkout`, { method: "POST", body: "{}" });
  assert.equal(checkout.status, 200);
  const webhookPayload = {
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: {
      id: "CAP-REC-1",
      custom_id: order.id,
      supplementary_data: { related_ids: { order_id: "LIVE-REC-WH" } },
    },
  };
  const webhookHeaders = {
    "x-test-admin": "1",
    "paypal-transmission-id": "tx-rec-1",
    "paypal-transmission-time": "2026-12-07T12:00:00Z",
    "paypal-transmission-sig": "sig-ok",
    "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-LIVE",
    "paypal-auth-algo": "SHA256withRSA",
  };
  const first = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: webhookHeaders,
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.applied, true);
  const dup = await api("/api/webhooks/payments/paypal", {
    method: "POST",
    headers: webhookHeaders,
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.reason, "duplicate_event");
  const [paid] = await db.select().from(ordersTable).where(eq(ordersTable.id, order.id));
  assert.equal(paid.paymentStatus, "paid");
});
