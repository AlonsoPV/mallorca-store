/**
 * Pure sale-classification helpers (no DB). Used by metrics + admin labels.
 */
import { isLivePayPalUrl, isSandboxPayPalUrl } from "../payments/sandbox-lock.ts";

export const SALES_TIMEZONE = "America/Mexico_City";

export type SaleClassification =
  | "confirmed"
  | "pending"
  | "verifying"
  | "refunded"
  | "sandbox"
  | "reconcile";

export const MANUAL_PAYMENT_METHODS = [
  "CASH",
  "CASH_ON_PICKUP",
  "TERMINAL",
  "TRANSFER",
  "COURTESY",
] as const;

export const GATEWAY_PAYMENT_METHODS = [
  "PAYPAL",
  "MERCADO_PAGO",
  "PAYMENT_LINK",
  "ONLINE",
] as const;

const MANUAL_SET = new Set<string>(MANUAL_PAYMENT_METHODS);
const GATEWAY_SET = new Set<string>(GATEWAY_PAYMENT_METHODS);

export type SaleAccountingInput = {
  paymentStatus: string;
  paymentMethod?: string | null;
  paymentLinkUrl?: string | null;
  amountPaid?: number | null;
  total?: number | null;
  paidAt?: Date | string | null;
  status?: string | null;
  paymentEnvironment?: "sandbox" | "live" | null;
  providerPaymentId?: string | null;
  providerCheckoutId?: string | null;
  paymentPaidAt?: Date | string | null;
  netAmount?: number | null;
  paypalFee?: number | null;
};

export type SaleAccountingResult = {
  classification: SaleClassification;
  isConfirmedSale: boolean;
  accountingPaidAt: Date | null;
  grossAmount: number;
  netAmount: number | null;
  netPending: boolean;
  label: string;
  reason: string;
};

const CLASSIFICATION_LABELS: Record<SaleClassification, string> = {
  confirmed: "Venta confirmada",
  pending: "Pedido pendiente",
  verifying: "Pago en verificación",
  refunded: "Venta reembolsada",
  sandbox: "Prueba Sandbox",
  reconcile: "Pendiente de conciliación",
};

export function mexicoDateString(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SALES_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function mexicoDayStart(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00-06:00`);
}

export function mexicoDayEndExclusive(dateStr: string): Date {
  const start = mexicoDayStart(dateStr);
  const next = new Date(start);
  next.setTime(start.getTime() + 24 * 60 * 60 * 1000);
  return next;
}

export function resolvePaymentEnvironment(input: {
  paymentEnvironment?: string | null;
  paymentLinkUrl?: string | null;
}): "sandbox" | "live" | null {
  if (input.paymentEnvironment === "sandbox" || input.paymentEnvironment === "live") {
    return input.paymentEnvironment;
  }
  if (isSandboxPayPalUrl(input.paymentLinkUrl)) return "sandbox";
  if (isLivePayPalUrl(input.paymentLinkUrl)) return "live";
  return null;
}

function asFinite(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isGatewayMethod(method: string | null | undefined): boolean {
  return Boolean(method && GATEWAY_SET.has(method));
}

function isManualMethod(method: string | null | undefined): boolean {
  return Boolean(method && MANUAL_SET.has(method));
}

function hasGatewayEvidence(input: SaleAccountingInput): boolean {
  const capture = String(input.providerPaymentId || "").trim();
  const checkout = String(input.providerCheckoutId || "").trim();
  const paidAt = toDate(input.paymentPaidAt) || toDate(input.paidAt);
  return Boolean((capture || checkout) && paidAt);
}

function hasManualEvidence(input: SaleAccountingInput): boolean {
  const paidAt = toDate(input.paidAt) || toDate(input.paymentPaidAt);
  const total = asFinite(input.total, 0);
  const amountPaid = asFinite(input.amountPaid, 0);
  return Boolean(paidAt && (amountPaid + 0.009 >= total || input.paymentStatus === "paid"));
}

export function classifySale(input: SaleAccountingInput): SaleAccountingResult {
  const env = resolvePaymentEnvironment(input);
  const status = String(input.paymentStatus || "unpaid");
  const method = input.paymentMethod ?? null;
  const accountingPaidAt = toDate(input.paymentPaidAt) || toDate(input.paidAt);
  const total = asFinite(input.total, 0);
  const amountPaid = asFinite(input.amountPaid, 0);
  const grossAmount = amountPaid > 0 ? amountPaid : total;
  const feeKnown = input.paypalFee != null && Number.isFinite(Number(input.paypalFee));
  const netKnown = input.netAmount != null && Number.isFinite(Number(input.netAmount));
  const netAmount = netKnown ? asFinite(input.netAmount) : null;

  const base = {
    accountingPaidAt,
    grossAmount,
    netAmount,
    netPending: !netKnown,
  };

  if (env === "sandbox" || isSandboxPayPalUrl(input.paymentLinkUrl)) {
    return {
      ...base,
      classification: "sandbox",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.sandbox,
      reason: "sandbox_environment",
    };
  }

  if (status === "processing") {
    return {
      ...base,
      classification: "verifying",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.verifying,
      reason: "payment_processing",
    };
  }

  if (status === "unpaid" || status === "failed" || status === "cancelled") {
    return {
      ...base,
      classification: "pending",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.pending,
      reason: `payment_${status}`,
    };
  }

  if (status === "partially_paid") {
    return {
      ...base,
      classification: "reconcile",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.reconcile,
      reason: "partially_paid",
    };
  }

  const paidLike =
    status === "paid" || status === "refunded" || status === "partially_refunded";

  if (paidLike) {
    if (isGatewayMethod(method)) {
      if (env !== "live" || !hasGatewayEvidence(input)) {
        return {
          ...base,
          classification: "reconcile",
          isConfirmedSale: false,
          label: CLASSIFICATION_LABELS.reconcile,
          reason: env !== "live" ? "gateway_missing_live_env" : "gateway_missing_evidence",
        };
      }
      if (status === "refunded" || status === "partially_refunded") {
        return {
          ...base,
          netAmount: status === "refunded" ? 0 : netAmount,
          netPending: status === "partially_refunded",
          classification: "refunded",
          isConfirmedSale: true,
          label: CLASSIFICATION_LABELS.refunded,
          reason: status,
        };
      }
      return {
        ...base,
        netPending: !feeKnown || !netKnown,
        classification: "confirmed",
        isConfirmedSale: true,
        label: CLASSIFICATION_LABELS.confirmed,
        reason: "gateway_live_capture",
      };
    }

    if (isManualMethod(method) || !method) {
      if (status === "paid" && !accountingPaidAt) {
        return {
          ...base,
          classification: "reconcile",
          isConfirmedSale: false,
          label: CLASSIFICATION_LABELS.reconcile,
          reason: "manual_missing_paid_at",
        };
      }
      if (status === "refunded" || status === "partially_refunded") {
        return {
          ...base,
          netAmount: status === "refunded" ? 0 : netAmount,
          classification: "refunded",
          isConfirmedSale: true,
          label: CLASSIFICATION_LABELS.refunded,
          reason: status,
        };
      }
      if (hasManualEvidence(input) || (status === "paid" && accountingPaidAt)) {
        return {
          ...base,
          netAmount: grossAmount,
          netPending: false,
          classification: "confirmed",
          isConfirmedSale: true,
          label: CLASSIFICATION_LABELS.confirmed,
          reason: "manual_paid",
        };
      }
    }

    return {
      ...base,
      classification: "reconcile",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.reconcile,
      reason: "paid_without_verified_evidence",
    };
  }

  if (input.status === "completed" && status !== "paid") {
    return {
      ...base,
      classification: "reconcile",
      isConfirmedSale: false,
      label: CLASSIFICATION_LABELS.reconcile,
      reason: "completed_without_paid",
    };
  }

  return {
    ...base,
    classification: "pending",
    isConfirmedSale: false,
    label: CLASSIFICATION_LABELS.pending,
    reason: "default_pending",
  };
}

export function todayMexicoRange(): { from: Date; to: Date; dateStr: string } {
  const dateStr = mexicoDateString();
  return {
    dateStr,
    from: mexicoDayStart(dateStr),
    to: mexicoDayEndExclusive(dateStr),
  };
}
