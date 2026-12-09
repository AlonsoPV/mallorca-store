/**
 * Parse PayPal seller_receivable_breakdown without inventing zeros.
 * Missing fields stay null — never coerce absent fee/net to 0.
 */

export type SellerReceivableBreakdown = {
  grossAmount: number | null;
  paypalFee: number | null;
  netAmount: number | null;
  currency: string | null;
  platformFees: Array<{ amount: number; currency: string | null }>;
  otherCharges: Array<{ label: string; amount: number; currency: string | null }>;
  raw: Record<string, unknown> | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asMoney(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function moneyFromObject(value: unknown): { amount: number | null; currency: string | null } {
  const record = asRecord(value);
  if (!record) return { amount: null, currency: null };
  return {
    amount: asMoney(record.value),
    currency: asString(record.currency_code)?.toUpperCase() ?? null,
  };
}

export function parseSellerReceivableBreakdown(
  captureOrPayload: Record<string, unknown> | null | undefined,
): SellerReceivableBreakdown {
  const empty: SellerReceivableBreakdown = {
    grossAmount: null,
    paypalFee: null,
    netAmount: null,
    currency: null,
    platformFees: [],
    otherCharges: [],
    raw: null,
  };
  if (!captureOrPayload) return empty;

  const breakdown = asRecord(captureOrPayload.seller_receivable_breakdown);
  if (!breakdown) return empty;

  const gross = moneyFromObject(breakdown.gross_amount);
  const fee = moneyFromObject(breakdown.paypal_fee);
  const net = moneyFromObject(breakdown.net_amount);
  const currency =
    gross.currency ?? fee.currency ?? net.currency ?? null;

  const platformFees: SellerReceivableBreakdown["platformFees"] = [];
  if (Array.isArray(breakdown.platform_fees)) {
    for (const entry of breakdown.platform_fees) {
      const feeObj = asRecord(entry);
      const amountObj = moneyFromObject(feeObj?.amount);
      if (amountObj.amount == null) continue;
      platformFees.push({ amount: amountObj.amount, currency: amountObj.currency });
    }
  }

  const otherCharges: SellerReceivableBreakdown["otherCharges"] = [];
  const receivable = moneyFromObject(breakdown.receivable_amount);
  if (
    receivable.amount != null &&
    net.amount != null &&
    Math.abs(receivable.amount - net.amount) > 0.0001
  ) {
    otherCharges.push({
      label: "receivable_amount",
      amount: receivable.amount,
      currency: receivable.currency,
    });
  }
  const exchange = asRecord(breakdown.exchange_rate);
  if (exchange) {
    const value = asMoney(exchange.value);
    if (value != null) {
      otherCharges.push({
        label: "exchange_rate",
        amount: value,
        currency: asString(exchange.source_currency)?.toUpperCase() ?? null,
      });
    }
  }

  return {
    grossAmount: gross.amount,
    paypalFee: fee.amount,
    netAmount: net.amount,
    currency,
    platformFees,
    otherCharges,
    raw: breakdown,
  };
}

export function receivablePatchFromBreakdown(
  breakdown: SellerReceivableBreakdown,
  source: "settle" | "admin_sync",
  syncedAt: Date = new Date(),
): {
  grossAmount: number | null;
  paypalFee: number | null;
  netAmount: number | null;
  feeCurrency: string | null;
  receivableBreakdown: Record<string, unknown> | null;
  receivableSyncedAt: Date;
  receivableSource: "settle" | "admin_sync";
} {
  return {
    grossAmount: breakdown.grossAmount,
    paypalFee: breakdown.paypalFee,
    netAmount: breakdown.netAmount,
    feeCurrency: breakdown.currency,
    receivableBreakdown: breakdown.raw,
    receivableSyncedAt: syncedAt,
    receivableSource: source,
  };
}

export type FinanceSyncMatchInput = {
  storeCaptureId: string | null;
  storeAmountPaid: number | null;
  storeCurrency: string | null;
  storeEnvironment: "sandbox" | "live" | null;
  paypalCaptureId: string | null;
  paypalAmount: number | null;
  paypalCurrency: string | null;
  paypalEnvironment: "sandbox" | "live";
  paypalCaptureStatus: string | null;
};

export type FinanceSyncDecision =
  | { ok: true }
  | { ok: false; code: string; error: string };

/** Compare store vs PayPal before writing receivable columns. */
export function decideFinanceSyncWrite(input: FinanceSyncMatchInput): FinanceSyncDecision {
  const storeCap = input.storeCaptureId?.trim() || null;
  const payCap = input.paypalCaptureId?.trim() || null;
  if (storeCap && payCap && storeCap !== payCap) {
    return {
      ok: false,
      code: "CAPTURE_ID_MISMATCH",
      error: "El ID de captura en tienda no coincide con PayPal",
    };
  }
  if (input.storeEnvironment && input.storeEnvironment !== input.paypalEnvironment) {
    return {
      ok: false,
      code: "ENVIRONMENT_MISMATCH",
      error: "El ambiente PayPal no coincide con el registrado en tienda",
    };
  }
  const storeCur = input.storeCurrency?.toUpperCase() || "MXN";
  const payCur = input.paypalCurrency?.toUpperCase() || null;
  if (payCur && storeCur !== payCur) {
    return {
      ok: false,
      code: "CURRENCY_MISMATCH",
      error: "La moneda PayPal no coincide con la del pedido",
    };
  }
  if (
    input.storeAmountPaid != null &&
    input.paypalAmount != null &&
    Number.isFinite(input.storeAmountPaid) &&
    Number.isFinite(input.paypalAmount)
  ) {
    const a = Math.round(input.storeAmountPaid * 100);
    const b = Math.round(input.paypalAmount * 100);
    if (a !== b) {
      return {
        ok: false,
        code: "AMOUNT_MISMATCH",
        error: "El importe capturado en PayPal no coincide con amount_paid",
      };
    }
  }
  const status = (input.paypalCaptureStatus || "").toUpperCase();
  if (status && status !== "COMPLETED") {
    return {
      ok: false,
      code: "CAPTURE_NOT_COMPLETED",
      error: "La captura PayPal no está COMPLETED; no se confirma ingreso neto",
    };
  }
  return { ok: true };
}
