import { PaymentGatewayError } from "./gateways/types.ts";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return LOCAL_HOSTS.has(normalized) || normalized.endsWith(".localhost");
}

export function resolveConfiguredPublicOrigin(
  envName: "STOREFRONT_PUBLIC_URL" | "PUBLIC_APP_URL",
  env: NodeJS.ProcessEnv = process.env,
  fallbackRequest?: { protocol?: string; host?: string | undefined },
): string {
  const rawConfigured = (
    env[envName] ||
    env.APP_BASE_URL ||
    (envName === "STOREFRONT_PUBLIC_URL" ? env.PUBLIC_APP_URL : env.STOREFRONT_PUBLIC_URL)
  )?.trim();

  if (env.NODE_ENV === "production") {
    if (!rawConfigured) {
      throw new PaymentGatewayError(
        "PUBLIC_URL_NOT_CONFIGURED",
        `${envName} must be configured with a public HTTPS origin in production`,
        503,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(rawConfigured);
    } catch {
      throw new PaymentGatewayError(
        "PUBLIC_URL_INVALID",
        `${envName} is not a valid URL`,
        503,
      );
    }
    if (parsed.protocol !== "https:" || isLoopbackHostname(parsed.hostname)) {
      throw new PaymentGatewayError(
        "PUBLIC_URL_INVALID",
        `${envName} must be a non-localhost HTTPS origin in production`,
        503,
      );
    }
    return parsed.origin;
  }

  const host = fallbackRequest?.host?.trim() ?? "";
  const protocol = fallbackRequest?.protocol?.trim() || "http";
  const raw = rawConfigured || (host ? `${protocol}://${host}` : "http://localhost:5173");
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (parsed.hostname.endsWith(".replit.app") || parsed.hostname.endsWith(".replit.dev")) {
      parsed.protocol = "https:";
    }
    return parsed.origin;
  } catch {
    return raw.replace(/\/$/, "");
  }
}

export function assertValidPayPalReturnUrls(
  urls: { returnUrl: string; cancelUrl: string },
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const [label, value] of [
    ["returnUrl", urls.returnUrl],
    ["cancelUrl", urls.cancelUrl],
  ] as const) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new PaymentGatewayError("PUBLIC_URL_INVALID", `Invalid PayPal ${label}`, 503);
    }
    if (env.NODE_ENV === "production") {
      if (parsed.protocol !== "https:" || isLoopbackHostname(parsed.hostname)) {
        throw new PaymentGatewayError(
          "PUBLIC_URL_INVALID",
          `PayPal ${label} must use HTTPS on a public domain in production`,
          503,
        );
      }
      const expectedRaw = (
        env.STOREFRONT_PUBLIC_URL ||
        env.PUBLIC_APP_URL ||
        "https://pasteleria-mallorca.mx"
      ).trim();
      let expected: URL;
      try {
        expected = new URL(expectedRaw);
      } catch {
        throw new PaymentGatewayError("PUBLIC_URL_INVALID", "Invalid configured public origin", 503);
      }
      if (parsed.origin !== expected.origin) {
        throw new PaymentGatewayError(
          "PUBLIC_URL_INVALID",
          `PayPal ${label} origin (${parsed.origin}) does not match configured public origin (${expected.origin})`,
          503,
        );
      }
    }
  }
}
