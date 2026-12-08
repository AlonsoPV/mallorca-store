import { amountsMatch } from "./gateways/http.ts";
import { shouldReuseCheckoutSession } from "./gateways/outcome.ts";
import type { GatewayPayment } from "./gateways/types.ts";
import { isSandboxPayPalUrl } from "./sandbox-lock.ts";

export type PaymentLinkEligibilityCode =
  | "eligible"
  | "paid"
  | "cancelled"
  | "refunded"
  | "invalid_amount"
  | "live_not_ready"
  | "requires_reconciliation";

export type PaymentLinkGatewayStatus =
  | "none"
  | "paid"
  | "pending_reusable"
  | "capture_pending"
  | "unknown";

export type PaymentLinkEligibility = {
  allowSend: boolean;
  code: PaymentLinkEligibilityCode;
  message: string;
  reuseSandboxLink: false;
};

const MESSAGES: Record<PaymentLinkEligibilityCode, string> = {
  eligible: "Listo para enviar un enlace de recuperación PayPal Live.",
  paid: "Este pedido ya está pagado.",
  cancelled: "El pedido está cancelado.",
  refunded: "El pedido tiene un reembolso y no admite un nuevo cobro.",
  invalid_amount: "El importe del pedido no es válido.",
  live_not_ready: "PayPal Live no está listo. No se puede enviar el enlace.",
  requires_reconciliation: "Requiere conciliación.",
};

export function paymentLinkEligibilityMessage(code: PaymentLinkEligibilityCode): string {
  return MESSAGES[code];
}

export function decidePaymentLinkEligibility(input: {
  status: string;
  paymentStatus: string;
  total: number;
  snapshotAmount?: number | null;
  productionLiveReady: boolean;
  paymentEnvironment?: string | null;
  paymentLinkUrl?: string | null;
  gatewayStatus?: PaymentLinkGatewayStatus;
}): PaymentLinkEligibility {
  const result = (code: PaymentLinkEligibilityCode): PaymentLinkEligibility => ({
    allowSend: code === "eligible",
    code,
    message: MESSAGES[code],
    reuseSandboxLink: false,
  });

  if (input.status === "cancelled" || input.paymentStatus === "cancelled") {
    return result("cancelled");
  }
  if (input.paymentStatus === "paid") return result("paid");
  if (input.paymentStatus === "refunded" || input.paymentStatus === "partially_refunded") {
    return result("refunded");
  }
  if (!(Number(input.total) > 0) || !Number.isFinite(Number(input.total))) {
    return result("invalid_amount");
  }
  if (
    input.snapshotAmount != null &&
    Number.isFinite(Number(input.snapshotAmount)) &&
    !amountsMatch(Number(input.total), Number(input.snapshotAmount))
  ) {
    return result("requires_reconciliation");
  }
  if (!input.productionLiveReady) return result("live_not_ready");

  if (input.gatewayStatus === "paid") return result("paid");
  const sandboxHistorical =
    input.paymentEnvironment === "sandbox" || isSandboxPayPalUrl(input.paymentLinkUrl);
  // Sandbox histórico: permitir enlace Live nuevo; nunca reutilizar el checkout sandbox.
  if (
    (input.gatewayStatus === "capture_pending" || input.gatewayStatus === "unknown") &&
    !sandboxHistorical
  ) {
    return result("requires_reconciliation");
  }

  return result("eligible");
}

export function classifyPaymentLinkGatewayStatus(input: {
  reconciledPaid?: boolean;
  fetchErrorCode?: string | null;
  payment?: Pick<GatewayPayment, "status" | "rawStatus"> | null;
}): PaymentLinkGatewayStatus {
  if (input.reconciledPaid) return "paid";
  if (input.fetchErrorCode === "PAYMENT_CAPTURE_PENDING") return "capture_pending";
  if (input.fetchErrorCode) return "unknown";
  const payment = input.payment;
  if (!payment) return "none";
  if (payment.status === "approved") return "paid";
  if (payment.status === "unknown") return "unknown";
  if (shouldReuseCheckoutSession(payment as GatewayPayment)) return "pending_reusable";
  if (payment.status === "pending") return "capture_pending";
  if (payment.status === "cancelled" || payment.status === "rejected") return "none";
  return "unknown";
}
