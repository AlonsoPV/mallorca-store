import { isPayPalOAuthMismatch } from "./gateways/paypal-oauth-state.ts";
import { PaymentGatewayError, gatewayCredentialsReady, type GatewayCode, type GatewayCredentials } from "./gateways/types.ts";

export type PaymentEnvironmentMode = "sandbox" | "live";

export type EnvironmentResolution = {
  effective: PaymentEnvironmentMode | "conflict";
  sandbox: boolean;
  explicit: boolean;
  conflict: string | null;
  providerValue: string | null;
  globalValue: string | null;
};

export type PaymentCredentialSource = "none" | "replit_secrets" | "admin" | "mixed";
export type EffectiveCredentialSource = "none" | "replit_secrets" | "admin";

export type GatewayConfigInspection = {
  credentials: GatewayCredentials;
  source: PaymentCredentialSource;
  effectiveSource: EffectiveCredentialSource;
  environment: PaymentEnvironmentMode | "conflict";
  environmentExplicit: boolean;
  conflict: string | null;
  legacyDbSettingsIgnored: boolean;
  legacyDbSandbox: boolean | null;
  webhookConfigured: boolean;
  productionLiveReady: boolean;
  productionBlockReason: string | null;
};

function emptyToNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function parseEnvironmentMode(raw: string | null): PaymentEnvironmentMode | "invalid" | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "sandbox") return "sandbox";
  if (normalized === "live" || normalized === "production") return "live";
  return "invalid";
}

export function resolveProviderEnvironment(
  provider: GatewayCode,
  env: NodeJS.ProcessEnv = process.env,
): EnvironmentResolution {
  const globalRaw = emptyToNull(env.PAYMENT_ENVIRONMENT);
  const providerKey = provider === "PAYPAL" ? "PAYPAL_ENVIRONMENT" : "MERCADOPAGO_ENVIRONMENT";
  const providerRaw = emptyToNull(env[providerKey]);

  const globalMode = parseEnvironmentMode(globalRaw);
  const providerMode = parseEnvironmentMode(providerRaw);

  if (globalMode === "invalid") {
    return {
      effective: "conflict",
      sandbox: true,
      explicit: false,
      conflict: `PAYMENT_CONFIG_CONFLICT: PAYMENT_ENVIRONMENT has invalid value`,
      providerValue: providerRaw,
      globalValue: globalRaw,
    };
  }
  if (providerMode === "invalid") {
    return {
      effective: "conflict",
      sandbox: true,
      explicit: false,
      conflict: `PAYMENT_CONFIG_CONFLICT: ${providerKey} has invalid value`,
      providerValue: providerRaw,
      globalValue: globalRaw,
    };
  }
  if (globalMode && providerMode && globalMode !== providerMode) {
    return {
      effective: "conflict",
      sandbox: true,
      explicit: false,
      conflict: `PAYMENT_CONFIG_CONFLICT: PAYMENT_ENVIRONMENT (${globalMode}) contradicts ${providerKey} (${providerMode})`,
      providerValue: providerRaw,
      globalValue: globalRaw,
    };
  }
  if (providerMode) {
    // Issue "Ambiente de pruebas": Sandbox is forced unless PAYMENT_ENVIRONMENT=live.
    // A provider-level live flag alone (PAYPAL_ENVIRONMENT / MERCADOPAGO_ENVIRONMENT) never enables live.
    if (providerMode === "live" && globalMode !== "live") {
      return {
        effective: "sandbox",
        sandbox: true,
        explicit: true,
        conflict: null,
        providerValue: providerRaw,
        globalValue: globalRaw,
      };
    }
    return {
      effective: providerMode,
      sandbox: providerMode === "sandbox",
      explicit: true,
      conflict: null,
      providerValue: providerRaw,
      globalValue: globalRaw,
    };
  }
  if (globalMode) {
    return {
      effective: globalMode,
      sandbox: globalMode === "sandbox",
      explicit: true,
      conflict: null,
      providerValue: null,
      globalValue: globalRaw,
    };
  }
  return {
    effective: "sandbox",
    sandbox: true,
    explicit: false,
    conflict: null,
    providerValue: null,
    globalValue: null,
  };
}

export function paymentSandboxFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  provider: GatewayCode = "PAYPAL",
): boolean {
  const resolved = resolveProviderEnvironment(provider, env);
  return resolved.effective !== "live";
}

export function credentialsFromEnv(
  provider: GatewayCode,
  env: NodeJS.ProcessEnv = process.env,
): GatewayCredentials {
  const sandbox = paymentSandboxFromEnv(env, provider);
  if (provider === "PAYPAL") {
    return {
      provider,
      sandbox,
      publicKey: emptyToNull(env.PAYPAL_CLIENT_ID),
      secret: emptyToNull(env.PAYPAL_CLIENT_SECRET),
      webhookSecret: emptyToNull(env.PAYPAL_WEBHOOK_ID),
    };
  }
  return {
    provider,
    sandbox,
    publicKey: emptyToNull(env.MERCADOPAGO_PUBLIC_KEY),
    secret: emptyToNull(env.MERCADOPAGO_ACCESS_TOKEN),
    webhookSecret: emptyToNull(env.MERCADOPAGO_WEBHOOK_SECRET),
  };
}

function hasCredentialValue(credentials: GatewayCredentials | null | undefined): boolean {
  if (!credentials) return false;
  return Boolean(
    credentials.publicKey?.trim() || credentials.secret?.trim() || credentials.webhookSecret?.trim(),
  );
}

/**
 * Explicit atomic credential precedence:
 * 1. Environment / Replit Secrets win atomically whenever any credential is defined in env.
 *    Stored DB rows are NEVER mixed field-by-field and DB `sandbox=true` cannot hijack Secrets.
 * 2. Stored DB credentials act as an atomic fallback only when env has zero credentials for the provider.
 * 3. While env is not explicitly "live", sandbox is always forced to true.
 */
export function overlayGatewayCredentials(
  stored: GatewayCredentials | null,
  envCredentials: GatewayCredentials,
  env: NodeJS.ProcessEnv = process.env,
): GatewayCredentials {
  const envRes = resolveProviderEnvironment(envCredentials.provider, env);
  const forceSandbox = envRes.effective !== "live";
  const envHasSecrets = hasCredentialValue(envCredentials);
  const storedHasSecrets = hasCredentialValue(stored);

  if (envHasSecrets) {
    return {
      provider: envCredentials.provider,
      sandbox: forceSandbox ? true : envCredentials.sandbox,
      publicKey: emptyToNull(envCredentials.publicKey ?? undefined),
      secret: emptyToNull(envCredentials.secret ?? undefined),
      webhookSecret: emptyToNull(envCredentials.webhookSecret ?? undefined),
    };
  }

  if (storedHasSecrets && stored) {
    return {
      provider: envCredentials.provider,
      sandbox: forceSandbox ? true : stored.sandbox,
      publicKey: emptyToNull(stored.publicKey ?? undefined),
      secret: emptyToNull(stored.secret ?? undefined),
      webhookSecret: emptyToNull(stored.webhookSecret ?? undefined),
    };
  }

  return {
    provider: envCredentials.provider,
    sandbox: forceSandbox ? true : envCredentials.sandbox,
    publicKey: null,
    secret: null,
    webhookSecret: null,
  };
}

export function describeCredentialSource(
  stored: GatewayCredentials | null,
  env: GatewayCredentials,
): PaymentCredentialSource {
  const fromAdmin = hasCredentialValue(stored);
  const fromEnv = hasCredentialValue(env);
  if (fromAdmin && fromEnv) return "mixed";
  if (fromAdmin) return "admin";
  if (fromEnv) return "replit_secrets";
  return "none";
}

export function buildGatewayInspection(
  provider: GatewayCode,
  stored: GatewayCredentials | null,
  env: NodeJS.ProcessEnv = process.env,
): GatewayConfigInspection {
  const envCredentials = credentialsFromEnv(provider, env);
  const envRes = resolveProviderEnvironment(provider, env);
  const credentials = overlayGatewayCredentials(stored, envCredentials, env);
  const source = describeCredentialSource(stored, envCredentials);
  const envHasSecrets = hasCredentialValue(envCredentials);
  const storedHasSecrets = hasCredentialValue(stored);
  const effectiveSource: EffectiveCredentialSource = envHasSecrets
    ? "replit_secrets"
    : storedHasSecrets
      ? "admin"
      : "none";
  const legacyDbSettingsIgnored = envHasSecrets && storedHasSecrets;
  const legacyDbSandbox = stored ? stored.sandbox : null;
  const webhookConfigured = Boolean(credentials.webhookSecret?.trim());
  const isProd = env.NODE_ENV === "production";

  let conflict = envRes.conflict;
  if (
    !conflict &&
    provider === "PAYPAL" &&
    envRes.explicit &&
    envRes.effective === "live" &&
    effectiveSource === "admin" &&
    stored?.sandbox === true
  ) {
    conflict =
      "PAYMENT_CONFIG_CONFLICT: stored DB PayPal credentials are sandbox while environment is live";
  }

  let productionBlockReason: string | null = null;
  if (conflict) {
    productionBlockReason = conflict;
  } else if (provider === "PAYPAL") {
    if (isProd && !envRes.explicit) {
      productionBlockReason =
        "PAYPAL_ENVIRONMENT_REQUIRED: configure PAYPAL_ENVIRONMENT=live (or PAYMENT_ENVIRONMENT=live) in production";
    } else if (isProd && envRes.effective !== "live") {
      productionBlockReason =
        "PAYPAL_SANDBOX_BLOCKED_IN_PRODUCTION: Sandbox is not permitted for PayPal in production";
    } else if (!gatewayCredentialsReady(credentials)) {
      productionBlockReason =
        "PAYPAL_CREDENTIALS_MISSING: PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are required";
    } else if (isProd && !webhookConfigured) {
      productionBlockReason =
        "PAYPAL_WEBHOOK_ID_REQUIRED: PAYPAL_WEBHOOK_ID is required in production";
    } else if (credentials.sandbox) {
      productionBlockReason = "PAYPAL_NOT_LIVE: effective PayPal mode is sandbox";
    }
  } else if (!gatewayCredentialsReady(credentials)) {
    productionBlockReason = "MERCADOPAGO_CREDENTIALS_MISSING";
  } else if (credentials.sandbox) {
    productionBlockReason = "MERCADOPAGO_NOT_LIVE";
  }

  const environment = conflict ? "conflict" : credentials.sandbox ? "sandbox" : "live";

  return {
    credentials,
    source,
    effectiveSource,
    environment,
    environmentExplicit: envRes.explicit,
    conflict,
    legacyDbSettingsIgnored,
    legacyDbSandbox,
    webhookConfigured,
    productionLiveReady: productionBlockReason === null && !credentials.sandbox,
    productionBlockReason,
  };
}

export function isGatewayInspectionReady(
  inspection: GatewayConfigInspection,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (inspection.conflict) return false;
  if (!gatewayCredentialsReady(inspection.credentials)) return false;
  if (inspection.credentials.provider === "PAYPAL") {
    if (isPayPalOAuthMismatch(inspection.credentials)) return false;
    if (env.NODE_ENV === "production" && !inspection.productionLiveReady) return false;
  }
  return true;
}

export function assertGatewayExecutionAllowed(
  inspection: GatewayConfigInspection,
  env: NodeJS.ProcessEnv = process.env,
): GatewayCredentials {
  if (inspection.conflict) {
    throw new PaymentGatewayError("PAYMENT_CONFIG_CONFLICT", inspection.conflict, 503);
  }
  if (!gatewayCredentialsReady(inspection.credentials)) {
    throw new PaymentGatewayError(
      "PAYMENT_PROVIDER_NOT_CONFIGURED",
      `${inspection.credentials.provider} is not configured`,
      503,
    );
  }
  if (inspection.credentials.provider === "PAYPAL") {
    if (env.NODE_ENV === "production" && inspection.productionBlockReason) {
      throw new PaymentGatewayError(
        "PAYMENT_PROVIDER_NOT_CONFIGURED",
        inspection.productionBlockReason,
        503,
      );
    }
    if (isPayPalOAuthMismatch(inspection.credentials)) {
      throw new PaymentGatewayError(
        "PAYMENT_CREDENTIALS_ENVIRONMENT_MISMATCH",
        "PayPal credentials failed OAuth verification for the active environment",
        503,
      );
    }
  }
  return inspection.credentials;
}
