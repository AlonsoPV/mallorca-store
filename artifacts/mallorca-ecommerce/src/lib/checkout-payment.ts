export type CheckoutFulfillment = "pickup" | "delivery";

export type CheckoutPaymentOption = {
  code: string;
};

const ONLINE_CODES = new Set(["PAYPAL", "MERCADO_PAGO", "ONLINE"]);
const CASH_CODES = new Set(["CASH_ON_PICKUP", "CASH"]);

export function isSandboxPaymentLink(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "sandbox.paypal.com" || host.endsWith(".sandbox.paypal.com");
  } catch {
    return false;
  }
}

export function orderHasSandboxPayment(order: {
  paymentEnvironment?: string | null;
  paymentLinkIsSandbox?: boolean;
  paymentLinkUrl?: string | null;
}): boolean {
  return Boolean(
    order.paymentLinkIsSandbox ||
      order.paymentEnvironment === "sandbox" ||
      isSandboxPaymentLink(order.paymentLinkUrl),
  );
}

export function sanitizeCustomerPaymentLink(order: {
  paymentEnvironment?: string | null;
  paymentLinkIsSandbox?: boolean;
  paymentLinkUrl?: string | null;
}): string | null {
  if (orderHasSandboxPayment(order)) return null;
  return order.paymentLinkUrl ?? null;
}

export function isOnlineCheckoutPayment(code: string | null | undefined): boolean {
  return Boolean(code && ONLINE_CODES.has(code));
}

export function selectCheckoutPaymentMethod(
  fulfillmentMethod: CheckoutFulfillment,
  available: CheckoutPaymentOption[],
  current: string,
): string {
  if (available.some((method) => method.code === current)) return current;
  if (available[0]) return available[0].code;
  return fulfillmentMethod === "pickup" ? "CASH_ON_PICKUP" : "PENDING";
}

export function deliveryPaymentBlocked(available: CheckoutPaymentOption[]): boolean {
  return available.length === 0;
}

export function checkoutPayCopy(
  fulfillmentMethod: CheckoutFulfillment,
  selected: string,
  availableCount: number,
): string {
  if (fulfillmentMethod === "delivery") {
    if (availableCount === 0) return "El envío se paga en línea";
    if (selected === "PAYPAL") return "Pagas con PayPal antes del envío";
    if (selected === "MERCADO_PAGO" || selected === "ONLINE") return "Pagas con Mercado Pago antes del envío";
    return "Pagas en línea antes del envío";
  }
  if (selected === "PAYPAL") return "Pagas con PayPal";
  if (selected === "MERCADO_PAGO" || selected === "ONLINE") return "Pagas con Mercado Pago";
  return "Efectivo al recoger";
}

export function checkoutCtaLabel(
  fulfillmentMethod: CheckoutFulfillment,
  selected: string,
  availableCount: number,
): string {
  if (fulfillmentMethod === "delivery" && availableCount === 0) {
    return "No hay pago en línea para envío";
  }
  if (selected === "PAYPAL") return "Pagar con PayPal";
  if (selected === "MERCADO_PAGO" || selected === "ONLINE") return "Pagar con Mercado Pago";
  if (fulfillmentMethod === "delivery") return "Pagar en línea";
  return "Confirmar pedido";
}

export function paypalReturnCheckoutId(search: string): string | null {
  const token = new URLSearchParams(search.replace(/^\?/, "")).get("token")?.trim();
  if (!token || token.length < 8 || token.length > 30) return null;
  if (/^[a-f0-9]{32,}$/i.test(token)) return null;
  return token;
}

export function isSettledPaymentError(error: unknown): boolean {
  const e = error as { status?: number; data?: { code?: string } | null };
  const code = e?.data?.code ?? "";
  return (
    e.status === 409 &&
    (code === "PAYMENT_ALREADY_RECORDED" || code === "PAYMENT_CAPTURE_PENDING")
  );
}

export function paymentSyncShouldStop(
  result: { paymentStatus?: string; reason?: string } | null,
  error: unknown,
): boolean {
  if (result) {
    if (result.paymentStatus === "paid" || result.paymentStatus === "failed") return true;
    return result.reason === "missing_checkout";
  }
  if (isSettledPaymentError(error)) return true;
  const e = error as { status?: number; data?: { code?: string } | null } | null;
  const status = e?.status ?? 0;
  const code = e?.data?.code ?? "";
  if (status === 409 && code === "PAYMENT_ENVIRONMENT_MISMATCH") return true;
  if (status === 404 || status === 400 || status === 401 || status === 403) return true;
  return status >= 500 && status !== 502 && status !== 503;
}

export function assertDeliveryPaymentAllowed(
  fulfillmentMethod: CheckoutFulfillment,
  requested: string | null | undefined,
): boolean {
  if (fulfillmentMethod !== "delivery") return true;
  if (!requested || requested === "PENDING" || CASH_CODES.has(requested)) return false;
  return true;
}
