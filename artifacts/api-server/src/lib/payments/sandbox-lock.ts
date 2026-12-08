import { paymentSandboxFromEnv } from "./credentials-env.ts";
import { PaymentGatewayError, type GatewayCode, type GatewayCredentials, type GatewayHttp } from "./gateways/types.ts";

export function livePaymentsBlocked(
  env: NodeJS.ProcessEnv = process.env,
  provider?: GatewayCode,
): boolean {
  return paymentSandboxFromEnv(env, provider);
}

export function enforceSandboxCredentials(
  credentials: GatewayCredentials,
  env: NodeJS.ProcessEnv = process.env,
): GatewayCredentials {
  const sandbox = livePaymentsBlocked(env, credentials.provider) ? true : credentials.sandbox;
  const next = { ...credentials, sandbox };
  if (!next.sandbox) return next;
  const secret = next.secret?.trim() ?? "";
  const publicKey = next.publicKey?.trim() ?? "";
  if (next.provider === "MERCADO_PAGO" && (secret.startsWith("APP_USR-") || publicKey.startsWith("APP_USR-"))) {
    throw new PaymentGatewayError(
      "PAYMENT_LIVE_BLOCKED",
      "Live Mercado Pago credentials are blocked while Sandbox is active",
      403,
    );
  }
  return next;
}

function parsePaymentUrl(url: string): URL {
  try {
    return new URL(url);
  } catch {
    throw new PaymentGatewayError("PAYMENT_PROVIDER_REJECTED", "Invalid payment URL", 502);
  }
}

function hostname(url: string): string {
  return parsePaymentUrl(url).hostname.toLowerCase();
}

export function isSandboxPayPalHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    normalized === "api-m.sandbox.paypal.com" ||
    normalized === "api.sandbox.paypal.com" ||
    normalized === "www.sandbox.paypal.com" ||
    normalized === "sandbox.paypal.com" ||
    normalized.endsWith(".sandbox.paypal.com")
  );
}

export function isLivePayPalHost(host: string): boolean {
  const normalized = host.toLowerCase();
  if (isSandboxPayPalHost(normalized)) return false;
  return (
    normalized === "api-m.paypal.com" ||
    normalized === "api.paypal.com" ||
    normalized === "www.paypal.com" ||
    normalized === "paypal.com" ||
    normalized.endsWith(".paypal.com")
  );
}

export function isSandboxPayPalUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return isSandboxPayPalHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function isLivePayPalUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return isLivePayPalHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isLiveMercadoPagoCheckoutHost(host: string): boolean {
  return (
    host === "www.mercadopago.com" ||
    host === "www.mercadopago.com.mx" ||
    host === "www.mercadopago.com.ar" ||
    host === "mercadopago.com"
  );
}

export function assertSandboxSafeUrl(url: string, sandbox: boolean): void {
  if (!sandbox) return;
  const host = hostname(url);
  if (isLivePayPalHost(host) || isLiveMercadoPagoCheckoutHost(host)) {
    throw new PaymentGatewayError(
      "PAYMENT_LIVE_BLOCKED",
      "Live payment hosts are blocked while Sandbox is active",
      403,
    );
  }
}

export function assertPayPalApproveUrl(credentials: GatewayCredentials, url: string): string {
  const parsed = parsePaymentUrl(url);
  if (parsed.protocol !== "https:") {
    throw new PaymentGatewayError("PAYMENT_PROVIDER_REJECTED", "PayPal checkout URL must use HTTPS", 502);
  }
  const host = parsed.hostname.toLowerCase();
  const forceSandbox = credentials.sandbox || livePaymentsBlocked(process.env, "PAYPAL");
  if (forceSandbox) {
    if (isLivePayPalHost(host)) {
      throw new PaymentGatewayError(
        "PAYMENT_LIVE_BLOCKED",
        "Live PayPal checkout URLs are blocked while Sandbox is active",
        403,
      );
    }
    if (!isSandboxPayPalHost(host)) {
      throw new PaymentGatewayError(
        "PAYMENT_PROVIDER_REJECTED",
        "PayPal Sandbox returned an unrecognized checkout host",
        502,
      );
    }
  } else {
    if (isSandboxPayPalHost(host)) {
      throw new PaymentGatewayError(
        "PAYMENT_SANDBOX_BLOCKED",
        "Sandbox PayPal hosts are blocked while Live is active",
        403,
      );
    }
    if (host !== "www.paypal.com" && host !== "paypal.com") {
      throw new PaymentGatewayError(
        "PAYMENT_PROVIDER_REJECTED",
        "PayPal Live returned an unrecognized checkout host",
        502,
      );
    }
  }
  return url;
}

export function assertSandboxSafeRedirect(credentials: GatewayCredentials, url: string): string {
  const forceSandbox = credentials.sandbox || livePaymentsBlocked(process.env, credentials.provider);
  assertSandboxSafeUrl(url, forceSandbox);
  if (credentials.provider === "PAYPAL") {
    return assertPayPalApproveUrl({ ...credentials, sandbox: forceSandbox }, url);
  }
  return url;
}

export function sandboxGuardedHttp(http: GatewayHttp, provider?: GatewayCode): GatewayHttp {
  return async (request) => {
    const forceSandbox = livePaymentsBlocked(process.env, provider);
    if (forceSandbox) {
      assertSandboxSafeUrl(request.url, true);
    } else {
      const host = hostname(request.url);
      if (isSandboxPayPalHost(host)) {
        throw new PaymentGatewayError(
          "PAYMENT_SANDBOX_BLOCKED",
          "Sandbox PayPal hosts are blocked while Live is active",
          403,
        );
      }
    }
    return http(request);
  };
}
