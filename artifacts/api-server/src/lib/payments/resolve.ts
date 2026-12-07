import { eq } from "drizzle-orm";
import {
  db,
  branchPaymentMethodsTable,
  paymentMethodConfigsTable,
  paymentProviderSettingsTable,
} from "@workspace/db";
import {
  DEFAULT_PAYMENT_METHOD_CONFIGS,
  mergePaymentConfigs,
  providerAvailabilityMap,
  resolveAvailableMethods as resolveAvailableMethodsPure,
} from "./catalog.ts";
import {
  assertGatewayExecutionAllowed,
  buildGatewayInspection,
  isGatewayInspectionReady,
  type GatewayConfigInspection,
  type PaymentCredentialSource,
} from "./credentials-env.ts";
import {
  PaymentGatewayError,
  isGatewayCode,
  type GatewayCredentials,
} from "./gateways/types.ts";
import { getPaymentProvider, setOnlineProviderConfigured } from "./providers.ts";
import { decryptSecret } from "./secrets.ts";
import type { CheckoutPaymentMethod, FulfillmentMethod, PaymentMethodConfig } from "./types.ts";

export { assertGatewayExecutionAllowed, isGatewayInspectionReady };

function mapConfig(row: typeof paymentMethodConfigsTable.$inferSelect): PaymentMethodConfig {
  return {
    code: row.code,
    name: row.name,
    provider: row.provider,
    enabled: row.enabled,
    sortOrder: row.sortOrder,
    allowPickup: row.allowPickup,
    allowDelivery: row.allowDelivery,
    configurationStatus: row.configurationStatus === "configured" ? "configured" : "not_configured",
    customerLabel: row.customerLabel,
    customerDescription: row.customerDescription ?? null,
  };
}

async function syncOnlineProviderConfiguration(configs: PaymentMethodConfig[]): Promise<void> {
  for (const provider of ["MERCADO_PAGO", "PAYPAL"] as const) {
    const inspection = await inspectGatewayConfiguration(provider);
    const ready = inspection ? isGatewayInspectionReady(inspection) : false;
    setOnlineProviderConfigured(provider, ready);
    for (const config of configs) {
      if (config.provider === provider) {
        config.configurationStatus = ready ? "configured" : "not_configured";
      }
    }
  }
}

export async function loadPaymentMethodConfigs(): Promise<PaymentMethodConfig[]> {
  let configs: PaymentMethodConfig[];
  try {
    const rows = await db.select().from(paymentMethodConfigsTable);
    configs = rows.length === 0 ? DEFAULT_PAYMENT_METHOD_CONFIGS : mergePaymentConfigs(rows.map(mapConfig));
  } catch {
    configs = DEFAULT_PAYMENT_METHOD_CONFIGS;
  }
  await syncOnlineProviderConfiguration(configs);
  return configs;
}

async function loadBranchOverlay(branchId: number): Promise<Record<string, boolean>> {
  try {
    const rows = await db
      .select()
      .from(branchPaymentMethodsTable)
      .where(eq(branchPaymentMethodsTable.branchId, branchId));
    return Object.fromEntries(rows.map((row) => [row.methodCode, row.enabled]));
  } catch {
    return {};
  }
}

export async function inspectGatewayConfiguration(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GatewayConfigInspection | null> {
  if (!isGatewayCode(provider)) return null;
  let stored: GatewayCredentials | null = null;
  try {
    const [row] = await db
      .select()
      .from(paymentProviderSettingsTable)
      .where(eq(paymentProviderSettingsTable.provider, provider));
    if (row) {
      stored = {
        provider,
        sandbox: row.sandbox ?? true,
        publicKey: row.publicKey ?? null,
        secret: decryptSecret(row.accessTokenEncrypted),
        webhookSecret: decryptSecret(row.webhookSecretEncrypted),
      };
    }
  } catch {
    stored = null;
  }
  return buildGatewayInspection(provider, stored, env);
}

export async function inspectGatewayCredentials(provider: string): Promise<{
  credentials: GatewayCredentials;
  source: PaymentCredentialSource;
  inspection: GatewayConfigInspection;
} | null> {
  const inspection = await inspectGatewayConfiguration(provider);
  if (!inspection) return null;
  return {
    credentials: inspection.credentials,
    source: inspection.source,
    inspection,
  };
}

export async function loadGatewayCredentials(provider: string): Promise<GatewayCredentials | null> {
  const inspected = await inspectGatewayCredentials(provider);
  return inspected?.credentials ?? null;
}

export async function loadExecutableGatewayCredentials(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GatewayCredentials> {
  const inspection = await inspectGatewayConfiguration(provider, env);
  if (!inspection) {
    throw new PaymentGatewayError("PAYMENT_PROVIDER_NOT_CONFIGURED", "Unknown payment provider", 404);
  }
  return assertGatewayExecutionAllowed(inspection, env);
}

export async function loadMercadoPagoConfigured(): Promise<boolean> {
  const inspection = await inspectGatewayConfiguration("MERCADO_PAGO");
  return inspection ? isGatewayInspectionReady(inspection) : false;
}

export async function resolveAvailableMethods(input: {
  branchId: number;
  fulfillmentMethod: FulfillmentMethod;
  audience?: "storefront" | "admin";
}): Promise<CheckoutPaymentMethod[]> {
  const configs = await loadPaymentMethodConfigs();
  const overlay = await loadBranchOverlay(input.branchId);

  const uniqueProviders = [...new Set(configs.map((row) => row.provider))];
  const availability = await Promise.all(
    uniqueProviders.map(async (code) => {
      const provider = getPaymentProvider(code);
      if (!provider) {
        return { provider: code, available: true, configurationStatus: "configured" as const };
      }
      return provider.getAvailability();
    }),
  );

  return resolveAvailableMethodsPure({
    fulfillmentMethod: input.fulfillmentMethod,
    configs,
    branchOverlay: overlay,
    providerAvailability: providerAvailabilityMap(availability),
    audience: input.audience ?? "storefront",
  });
}
