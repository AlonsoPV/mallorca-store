import { logger } from "../../logger.ts";
import {
  clearPayPalTokenCache,
  deleteCachedPayPalToken,
  getCachedPayPalToken,
  getPayPalOAuthStatus,
  isPayPalOAuthMismatch,
  payPalOAuthFingerprint,
  setCachedPayPalToken,
  setPayPalOAuthStatus,
  type PayPalOAuthStatus,
} from "./paypal-oauth-state.ts";
export {
  clearPayPalTokenCache,
  getPayPalOAuthStatus,
  isPayPalOAuthMismatch,
  type PayPalOAuthStatus,
};
import {
  asNumber,
  asRecord,
  asString,
  assertProviderOk,
  assertRedirectUrl,
  defaultGatewayHttp,
  readJson,
  toMoneyString,
} from "./http.ts";
import {
  PaymentGatewayError,
  type CreateCheckoutInput,
  type GatewayCredentials,
  type GatewayHttp,
  type GatewayPayment,
  type GatewayWebhookEvent,
  type PaymentGateway,
} from "./types.ts";
import { parseSellerReceivableBreakdown } from "./receivable-breakdown.ts";
import {
  assertSandboxSafeRedirect,
  isLivePayPalHost,
  isSandboxPayPalHost,
  livePaymentsBlocked,
  sandboxGuardedHttp,
} from "../sandbox-lock.ts";

export function payPalApiBase(sandbox: boolean): string {
  return sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
}

function requireClient(credentials: GatewayCredentials): { clientId: string; secret: string } {
  const clientId = credentials.publicKey?.trim() ?? "";
  const secret = credentials.secret?.trim() ?? "";
  if (!clientId || !secret) {
    throw new PaymentGatewayError("PAYMENT_PROVIDER_NOT_CONFIGURED", "PayPal is not configured", 503);
  }
  return { clientId, secret };
}

function mapOrderStatus(status: string): GatewayPayment["status"] {
  switch (status) {
    case "COMPLETED":
      return "approved";
    case "APPROVED":
    case "CREATED":
    case "SAVED":
    case "PAYER_ACTION_REQUIRED":
      return "pending";
    case "VOIDED":
      return "cancelled";
    case "DECLINED":
      return "rejected";
    default:
      return "unknown";
  }
}

function mapCaptureStatus(status: string): GatewayPayment["status"] {
  switch (status) {
    case "COMPLETED":
      return "approved";
    case "PENDING":
      return "pending";
    case "DECLINED":
    case "FAILED":
      return "rejected";
    case "REFUNDED":
    case "PARTIALLY_REFUNDED":
      return "refunded";
    default:
      return "unknown";
  }
}

function paymentFromOrder(payload: Record<string, unknown>): GatewayPayment {
  const units = Array.isArray(payload.purchase_units) ? payload.purchase_units : [];
  const unit = asRecord(units[0]);
  const payments = asRecord(unit?.payments);
  const captures = Array.isArray(payments?.captures) ? payments.captures : [];
  const capture = asRecord(captures[0]);
  const amount = asRecord(capture?.amount) ?? asRecord(unit?.amount);
  const rawStatus = asString(capture?.status) ?? asString(payload.status) ?? "unknown";
  const status = capture ? mapCaptureStatus(rawStatus) : mapOrderStatus(rawStatus);
  const receivable = capture ? parseSellerReceivableBreakdown(capture) : parseSellerReceivableBreakdown(null);
  return {
    provider: "PAYPAL",
    checkoutId: asString(payload.id) ?? "",
    providerPaymentId: asString(capture?.id) ?? asString(payload.id) ?? "",
    status,
    amount: asNumber(amount?.value),
    currency: asString(amount?.currency_code)?.toUpperCase() ?? null,
    externalReference: asString(capture?.custom_id) ?? asString(unit?.custom_id) ?? asString(unit?.reference_id),
    rawStatus,
    receivable: receivable.raw ? receivable : null,
  };
}

async function accessToken(
  http: GatewayHttp,
  credentials: GatewayCredentials,
  options: { bypassCache?: boolean } = {},
): Promise<{ token: string; base: string }> {
  const { clientId, secret } = requireClient(credentials);
  const base = payPalApiBase(credentials.sandbox);
  const expectedBase = credentials.sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
  if (base !== expectedBase) {
    throw new PaymentGatewayError("PAYMENT_CONFIG_CONFLICT", "PayPal API base mismatch", 503);
  }
  const cacheKey = payPalOAuthFingerprint(credentials) ?? `${base}:${clientId}`;
  if (!options.bypassCache) {
    const cachedToken = getCachedPayPalToken(cacheKey);
    if (cachedToken) return { token: cachedToken, base };
  }
  const res = await http({
    method: "POST",
    url: `${base}/v1/oauth2/token`,
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (res.status === 401 || res.status === 403) {
    setPayPalOAuthStatus(cacheKey, "mismatch");
    deleteCachedPayPalToken(cacheKey);
    throw new PaymentGatewayError(
      "PAYMENT_CREDENTIALS_ENVIRONMENT_MISMATCH",
      `PayPal OAuth rejected credentials for ${credentials.sandbox ? "Sandbox" : "Live"} environment (${res.status})`,
      502,
    );
  }
  const payload = assertProviderOk(res, "token") as Record<string, unknown>;
  const token = asString(payload.access_token);
  if (!token) {
    throw new PaymentGatewayError("PAYMENT_PROVIDER_REJECTED", "PayPal did not return an access token", 502);
  }
  setPayPalOAuthStatus(cacheKey, "verified");
  const expiresIn = asNumber(payload.expires_in) ?? 300;
  setCachedPayPalToken(cacheKey, token, expiresIn);
  return { token, base };
}

export type PayPalVerifyResult = {
  ok: boolean;
  environment: "sandbox" | "live";
  host: string;
  oauthStatus: PayPalOAuthStatus | "error";
  webhookIdConfigured: boolean;
  errorCode: string | null;
  message: string;
};

/**
 * Non-financial PayPal credential & environment verification.
 * Performs ONLY `POST /v1/oauth2/token` against the active environment host; never creates orders or captures.
 */
export async function verifyPayPalCredentials(
  credentials: GatewayCredentials,
  http: GatewayHttp = defaultGatewayHttp,
): Promise<PayPalVerifyResult> {
  const environment = credentials.sandbox ? "sandbox" : "live";
  const host = payPalApiBase(credentials.sandbox);
  const webhookIdConfigured = Boolean(credentials.webhookSecret?.trim());
  const call = sandboxGuardedHttp(http, "PAYPAL");
  try {
    await accessToken(call, credentials, { bypassCache: true });
    return {
      ok: true,
      environment,
      host,
      oauthStatus: "verified",
      webhookIdConfigured,
      errorCode: null,
      message: `OAuth ${environment.toUpperCase()} verificado contra ${host}`,
    };
  } catch (error) {
    const code = error instanceof PaymentGatewayError ? error.code : "PAYPAL_VERIFY_FAILED";
    const message = error instanceof Error ? error.message : "No se pudo verificar PayPal";
    return {
      ok: false,
      environment,
      host,
      oauthStatus: code === "PAYMENT_CREDENTIALS_ENVIRONMENT_MISMATCH" ? "mismatch" : "error",
      webhookIdConfigured,
      errorCode: code,
      message,
    };
  }
}

function paymentFromCapture(payload: Record<string, unknown>): GatewayPayment {
  const amount = asRecord(payload.amount);
  const related = asRecord(asRecord(payload.supplementary_data)?.related_ids);
  const rawStatus = asString(payload.status) ?? "unknown";
  const receivable = parseSellerReceivableBreakdown(payload);
  return {
    provider: "PAYPAL",
    checkoutId: asString(related?.order_id) ?? asString(payload.id) ?? "",
    providerPaymentId: asString(payload.id) ?? "",
    status: mapCaptureStatus(rawStatus),
    amount: asNumber(amount?.value),
    currency: asString(amount?.currency_code)?.toUpperCase() ?? null,
    externalReference: asString(payload.custom_id),
    rawStatus,
    receivable: receivable.raw ? receivable : null,
  };
}

async function readCapture(
  http: GatewayHttp,
  credentials: GatewayCredentials,
  captureId: string,
): Promise<GatewayPayment> {
  const { token, base } = await accessToken(http, credentials);
  const payload = assertProviderOk(
    await http({
      method: "GET",
      url: `${base}/v2/payments/captures/${encodeURIComponent(captureId)}`,
      headers: { Authorization: `Bearer ${token}` },
    }),
    "capture",
  ) as Record<string, unknown>;
  return paymentFromCapture(payload);
}

async function readOrder(http: GatewayHttp, credentials: GatewayCredentials, orderId: string): Promise<GatewayPayment> {
  const { token, base } = await accessToken(http, credentials);
  const response = await http({
    method: "GET",
    url: `${base}/v2/checkout/orders/${encodeURIComponent(orderId)}`,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return readCapture(http, credentials, orderId);
  const payload = assertProviderOk(response, "payment") as Record<string, unknown>;
  return paymentFromOrder(payload);
}

export type PayPalInspectCapture = {
  id: string | null;
  status: string | null;
  amount: number | null;
  currency: string | null;
  grossAmount: number | null;
  paypalFee: number | null;
  netAmount: number | null;
  feeCurrency: string | null;
  feePending: boolean;
};

export type PayPalInspectResult = {
  readOnly: true;
  captured: false;
  environment: "sandbox" | "live";
  host: string;
  checkoutId: string;
  status: string | null;
  intent: string | null;
  amount: number | null;
  currency: string | null;
  externalReference: string | null;
  captures: PayPalInspectCapture[];
  payment: GatewayPayment;
};

/**
 * Capture-safe PayPal inspection: OAuth + GET checkout/orders only.
 * Never calls /capture. Use this for historical reconciliation.
 */
export async function inspectPayPalCheckout(
  credentials: GatewayCredentials,
  checkoutId: string,
  http: GatewayHttp = defaultGatewayHttp,
): Promise<PayPalInspectResult> {
  const call = sandboxGuardedHttp(http, "PAYPAL");
  const environment = credentials.sandbox ? "sandbox" : "live";
  const host = payPalApiBase(credentials.sandbox);
  const { token, base } = await accessToken(call, credentials);
  const response = await call({
    method: "GET",
    url: `${base}/v2/checkout/orders/${encodeURIComponent(checkoutId)}`,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404) {
    throw new PaymentGatewayError("PAYPAL_ORDER_NOT_FOUND", "PayPal order not found", 404);
  }
  const payload = assertProviderOk(response, "payment") as Record<string, unknown>;
  const payment = paymentFromOrder(payload);
  const unit = asRecord(Array.isArray(payload.purchase_units) ? payload.purchase_units[0] : null);
  const payments = asRecord(unit?.payments);
  const capturesRaw = Array.isArray(payments?.captures) ? payments.captures : [];
  const captures: PayPalInspectCapture[] = capturesRaw
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map((entry) => {
      const amount = asRecord(entry.amount);
      const receivable = parseSellerReceivableBreakdown(entry);
      return {
        id: asString(entry.id),
        status: asString(entry.status),
        amount: asNumber(amount?.value),
        currency: asString(amount?.currency_code)?.toUpperCase() ?? null,
        grossAmount: receivable.grossAmount,
        paypalFee: receivable.paypalFee,
        netAmount: receivable.netAmount,
        feeCurrency: receivable.currency,
        feePending: !receivable.raw || receivable.paypalFee == null,
      };
    });
  return {
    readOnly: true,
    captured: false,
    environment,
    host,
    checkoutId: asString(payload.id) ?? checkoutId,
    status: asString(payload.status),
    intent: asString(payload.intent),
    amount: payment.amount,
    currency: payment.currency,
    externalReference: payment.externalReference,
    captures,
    payment,
  };
}

export function createPayPalGateway(http: GatewayHttp = defaultGatewayHttp): PaymentGateway {
  const call = sandboxGuardedHttp(http, "PAYPAL");
  return {
    code: "PAYPAL",
    async createCheckout(credentials, input: CreateCheckoutInput) {
      const value = toMoneyString(input.amount);
      if (!(Number(value) > 0)) {
        throw new PaymentGatewayError("INVALID_AMOUNT", "Invalid payment amount", 400);
      }
      const { token, base } = await accessToken(call, credentials);
      const payload = assertProviderOk(
        await call({
          method: "POST",
          url: `${base}/v2/checkout/orders`,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "PayPal-Request-Id": input.invoiceId,
          },
          body: JSON.stringify({
            intent: "CAPTURE",
            purchase_units: [
              {
                reference_id: input.orderId,
                custom_id: input.orderId,
                invoice_id: input.invoiceId.slice(0, 127),
                description: input.description.slice(0, 127),
                amount: { currency_code: "MXN", value },
              },
            ],
            payment_source: {
              paypal: {
                experience_context: {
                  brand_name: "Pasteleria Mallorca",
                  locale: "es-MX",
                  landing_page: "LOGIN",
                  user_action: "PAY_NOW",
                  shipping_preference: "NO_SHIPPING",
                  return_url: input.returnUrl,
                  cancel_url: input.cancelUrl,
                },
              },
            },
          }),
        }),
        "checkout",
      ) as Record<string, unknown>;
      const reference = asString(payload.id);
      const links = Array.isArray(payload.links) ? payload.links : [];
      const approve = links
        .map((link) => asRecord(link))
        .find((link) => link && (link.rel === "payer-action" || link.rel === "approve"));
      const redirect = asString(approve?.href);
      if (!reference || !redirect) {
        throw new PaymentGatewayError("PAYMENT_PROVIDER_REJECTED", "PayPal did not return a checkout URL", 502);
      }
      return {
        provider: "PAYPAL",
        providerReference: reference,
        redirectUrl: assertSandboxSafeRedirect(credentials, assertRedirectUrl(redirect)),
        mode: "redirect",
      };
    },
    async fetchPayment(credentials, lookupId) {
      const current = await readOrder(call, credentials, lookupId);
      if (current.status === "approved") return current;
      if (current.rawStatus !== "APPROVED") return current;
      const { token, base } = await accessToken(call, credentials);
      const response = await call({
        method: "POST",
        url: `${base}/v2/checkout/orders/${encodeURIComponent(lookupId)}/capture`,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Prefer: "return=representation",
          "PayPal-Request-Id": `capture:${lookupId}`,
        },
        body: "{}",
      });
      if (response.status === 422) return readOrder(call, credentials, lookupId);
      const payload = assertProviderOk(response, "capture") as Record<string, unknown>;
      const captured = paymentFromOrder(payload);
      if (captured.amount == null || !captured.currency) {
        return readOrder(call, credentials, lookupId);
      }
      return captured;
    },
    parseWebhook(input): GatewayWebhookEvent {
      const body = asRecord(input.body);
      const eventType = asString(body?.event_type) ?? "";
      const resource = asRecord(body?.resource);
      if (!resource) return { kind: "ignored" };
      if (eventType === "CHECKOUT.ORDER.APPROVED" || eventType === "CHECKOUT.ORDER.COMPLETED") {
        const lookupId = asString(resource.id);
        if (!lookupId) return { kind: "ignored" };
        const unit = asRecord(Array.isArray(resource.purchase_units) ? resource.purchase_units[0] : null);
        return {
          kind: "payment",
          lookupId,
          externalReference: asString(unit?.custom_id) ?? asString(unit?.reference_id),
        };
      }
      if (
        eventType === "PAYMENT.CAPTURE.COMPLETED" ||
        eventType === "PAYMENT.CAPTURE.DENIED" ||
        eventType === "PAYMENT.CAPTURE.REFUNDED" ||
        eventType === "PAYMENT.CAPTURE.PENDING"
      ) {
        const related = asRecord(asRecord(resource.supplementary_data)?.related_ids);
        const lookupId = asString(related?.order_id) ?? asString(resource.id);
        if (!lookupId) return { kind: "ignored" };
        return {
          kind: "payment",
          lookupId,
          externalReference: asString(resource.custom_id),
        };
      }
      return { kind: "ignored" };
    },
    async verifyWebhook(credentials, input) {
      const webhookId = credentials.webhookSecret?.trim();
      const transmissionId = input.headers["paypal-transmission-id"];
      const transmissionTime = input.headers["paypal-transmission-time"];
      const transmissionSig = input.headers["paypal-transmission-sig"];
      const certUrl = input.headers["paypal-cert-url"];
      const authAlgo = input.headers["paypal-auth-algo"];
      if (!webhookId) {
        logger.warn({ provider: "PAYPAL", stage: "webhook_verify" }, "paypal webhook id missing");
        return false;
      }
      if (!transmissionId || !transmissionTime || !transmissionSig || !certUrl || !authAlgo) {
        logger.warn({ provider: "PAYPAL", stage: "webhook_verify" }, "paypal webhook headers missing");
        return false;
      }
      let parsedCert: URL;
      try {
        parsedCert = new URL(certUrl);
      } catch {
        return false;
      }
      if (parsedCert.protocol !== "https:") return false;
      const certHost = parsedCert.hostname.toLowerCase();
      const forceSandbox = credentials.sandbox || livePaymentsBlocked(process.env, "PAYPAL");
      if (forceSandbox) {
        if (!isSandboxPayPalHost(certHost)) {
          logger.warn({ provider: "PAYPAL", certHost, stage: "webhook_verify" }, "non-sandbox cert host rejected in sandbox");
          return false;
        }
      } else {
        if (isSandboxPayPalHost(certHost) || !isLivePayPalHost(certHost)) {
          logger.warn({ provider: "PAYPAL", certHost, stage: "webhook_verify" }, "sandbox/invalid cert host rejected in live");
          return false;
        }
      }
      const { token, base } = await accessToken(call, credentials);
      const response = await call({
        method: "POST",
        url: `${base}/v1/notifications/verify-webhook-signature`,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          auth_algo: authAlgo,
          cert_url: certUrl,
          transmission_id: transmissionId,
          transmission_sig: transmissionSig,
          transmission_time: transmissionTime,
          webhook_id: webhookId,
          webhook_event: input.body,
        }),
      });
      const payload = readJson(response.body);
      return response.status >= 200 && response.status < 300 && asRecord(payload)?.verification_status === "SUCCESS";
    },
  };
}
