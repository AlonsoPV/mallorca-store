import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPaymentLinkEmail,
  PAYMENT_LINK_TEMPLATE_VERSION,
} from "./payment-link-email.ts";

describe("buildPaymentLinkEmail", () => {
  it("renders the corporate invite copy with CTA and plain-text link", () => {
    const email = buildPaymentLinkEmail({
      orderNumber: "M-1042",
      total: 700,
      customerFirstName: "Ana",
      branchName: "Reforma",
      branchPhone: "5550001122",
      payUrl: "https://pasteleria-mallorca.mx/pagar/abc",
    });
    assert.equal(email.subject, "Completa el pago de tu pedido M-1042 | Mallorca");
    assert.equal(email.templateVersion, PAYMENT_LINK_TEMPLATE_VERSION);
    assert.match(email.html, /Hola Ana,/);
    assert.match(email.html, /todavía está pendiente la confirmación del pago/);
    assert.match(email.html, /Completar mi pago/);
    assert.match(email.html, /https:\/\/pasteleria-mallorca\.mx\/pagar\/abc/);
    assert.match(email.html, /Método de pago: PayPal/);
    assert.doesNotMatch(email.html, /sandbox/i);
    assert.doesNotMatch(email.html, /urgente/i);
    assert.match(email.text, /completa el pago de forma segura/);
    assert.match(email.text, /https:\/\/pasteleria-mallorca\.mx\/pagar\/abc/);
  });
});
