import { escapeHtml, money } from "../../../../../lib/purchase-result.mjs";

export const PAYMENT_LINK_PREVIEW_PATH = "/pagar/vista-previa";
export const PAYMENT_LINK_TEMPLATE_ID = "payment_link_invite";
export const PAYMENT_LINK_TEMPLATE_VERSION = "2";

export type PaymentLinkEmailInput = {
  orderNumber: string;
  total: number;
  currency?: string;
  customerFirstName?: string | null;
  branchName?: string | null;
  branchPhone?: string | null;
  payUrl: string;
};

export type PaymentLinkEmailContent = {
  subject: string;
  html: string;
  text: string;
  templateId: typeof PAYMENT_LINK_TEMPLATE_ID;
  templateVersion: typeof PAYMENT_LINK_TEMPLATE_VERSION;
};

export function buildPaymentLinkEmail(input: PaymentLinkEmailInput): PaymentLinkEmailContent {
  const e = escapeHtml;
  const total = money(input.total);
  const orderNumber = String(input.orderNumber || "").trim() || "pedido";
  const firstName = String(input.customerFirstName || "").trim();
  const greeting = firstName ? `Hola ${firstName},` : "Hola,";
  const subject = `Completa el pago de tu pedido ${orderNumber} | Mallorca`;
  const payUrl = new URL(input.payUrl);
  if (!["https:", "http:"].includes(payUrl.protocol)) {
    throw new Error("INVALID_PUBLIC_URL");
  }
  const absolute = payUrl.toString();
  const contact = input.branchPhone
    ? `Si tienes alguna duda, estamos para ayudarte. Puedes escribirnos o llamar a ${input.branchName || "tu sucursal"} al ${input.branchPhone}.`
    : "Si tienes alguna duda, estamos para ayudarte.";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:auto;color:#362521;line-height:1.5"><h1 style="color:#713645;font-size:28px;margin:0 0 12px">MALLORCA</h1><p>${e(greeting)}</p><p>Gracias por elegir Mallorca.</p><p>Tu pedido <strong>#${e(orderNumber)}</strong> ya está registrado, pero todavía está pendiente la confirmación del pago.</p><p>Para continuar con tu compra, puedes completar el pago de forma segura desde el siguiente enlace.</p><p style="margin:28px 0"><a href="${e(absolute)}" style="display:inline-block;background:#713645;color:#ffffff;padding:14px 22px;text-decoration:none;font-weight:600">Completar mi pago</a></p><p style="font-size:13px;color:#5c4a45">Si el botón no funciona, copia y pega este enlace en tu navegador:<br><a href="${e(absolute)}" style="color:#713645;word-break:break-all">${e(absolute)}</a></p><h2 style="font-size:16px;color:#713645;margin:28px 0 8px">Resumen de tu pedido</h2><p style="margin:0">Número de pedido: <strong>#${e(orderNumber)}</strong><br>Total pendiente: <strong>${e(total)}</strong><br>Método de pago: PayPal</p><p>Si ya realizaste el pago, no es necesario que vuelvas a hacerlo. Puedes contactarnos para ayudarte a verificarlo.</p><p>${e(contact)}</p><p>Gracias por confiar en Mallorca.</p><p><strong>Pastelería Mallorca</strong></p></div>`;
  const text = [
    greeting,
    "",
    "Gracias por elegir Mallorca.",
    "",
    `Tu pedido #${orderNumber} ya está registrado, pero todavía está pendiente la confirmación del pago.`,
    "",
    "Para continuar con tu compra, completa el pago de forma segura:",
    absolute,
    "",
    "Resumen de tu pedido",
    `Número de pedido: #${orderNumber}`,
    `Total pendiente: ${total}`,
    "Método de pago: PayPal",
    "",
    "Si ya realizaste el pago, no es necesario que vuelvas a hacerlo.",
    contact,
    "",
    "Gracias por confiar en Mallorca.",
    "Pastelería Mallorca",
  ].join("\n");
  return {
    subject,
    html,
    text,
    templateId: PAYMENT_LINK_TEMPLATE_ID,
    templateVersion: PAYMENT_LINK_TEMPLATE_VERSION,
  };
}
