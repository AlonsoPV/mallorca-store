import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySale,
  mexicoDateString,
  mexicoDayEndExclusive,
  mexicoDayStart,
} from "./confirmed-sales-core.ts";

test("1. pedido creado sin pagar no es venta", () => {
  const r = classifySale({
    paymentStatus: "unpaid",
    paymentMethod: "PAYPAL",
    total: 500,
    amountPaid: 0,
  });
  assert.equal(r.isConfirmedSale, false);
  assert.equal(r.classification, "pending");
});

test("2. PayPal processing es verificación", () => {
  const r = classifySale({
    paymentStatus: "processing",
    paymentMethod: "PAYPAL",
    total: 500,
  });
  assert.equal(r.classification, "verifying");
  assert.equal(r.isConfirmedSale, false);
});

test("3. orden aprobada sin captura (paid sin evidencia) → reconcile", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 500,
    amountPaid: 500,
    paymentEnvironment: "live",
    providerCheckoutId: null,
    providerPaymentId: null,
    paidAt: new Date("2026-12-09T18:00:00Z"),
  });
  assert.equal(r.isConfirmedSale, false);
  assert.equal(r.classification, "reconcile");
});

test("4. captura PayPal completada live cuenta como venta", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 500,
    amountPaid: 500,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-1",
    paymentPaidAt: new Date("2026-12-09T18:00:00Z"),
    netAmount: 480,
    paypalFee: 20,
  });
  assert.equal(r.isConfirmedSale, true);
  assert.equal(r.classification, "confirmed");
  assert.equal(r.netPending, false);
  assert.equal(r.netAmount, 480);
});

test("5. un solo pedido no se duplica por clasificación (identidad estable)", () => {
  const input = {
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 700,
    amountPaid: 700,
    paymentEnvironment: "live" as const,
    providerPaymentId: "CAP-DUP",
    paymentPaidAt: new Date("2026-12-09T12:00:00Z"),
  };
  const a = classifySale(input);
  const b = classifySale(input);
  assert.equal(a.isConfirmedSale, b.isConfirmedSale);
  assert.equal(a.grossAmount, b.grossAmount);
});

test("6. sandbox marcado paid no es venta", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 100,
    amountPaid: 100,
    paymentEnvironment: "sandbox",
    providerPaymentId: "CAP-SB",
    paymentPaidAt: new Date(),
  });
  assert.equal(r.classification, "sandbox");
  assert.equal(r.isConfirmedSale, false);
});

test("7. cancelado sin pago → pending", () => {
  const r = classifySale({
    paymentStatus: "cancelled",
    paymentMethod: "PAYPAL",
    status: "cancelled",
    total: 200,
  });
  assert.equal(r.isConfirmedSale, false);
  assert.equal(r.classification, "pending");
});

test("8. cancelado con pago capturado → venta reembolsada / confirmada histórica", () => {
  const r = classifySale({
    paymentStatus: "refunded",
    paymentMethod: "PAYPAL",
    status: "cancelled",
    total: 200,
    amountPaid: 200,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-R",
    paymentPaidAt: new Date("2026-12-08T12:00:00Z"),
  });
  assert.equal(r.isConfirmedSale, true);
  assert.equal(r.classification, "refunded");
  assert.equal(r.netAmount, 0);
});

test("9. reembolso parcial → refunded + net pending", () => {
  const r = classifySale({
    paymentStatus: "partially_refunded",
    paymentMethod: "PAYPAL",
    total: 300,
    amountPaid: 300,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-PR",
    paymentPaidAt: new Date(),
    netAmount: 150,
  });
  assert.equal(r.isConfirmedSale, true);
  assert.equal(r.classification, "refunded");
  assert.equal(r.netPending, true);
});

test("10. reembolso total → net 0", () => {
  const r = classifySale({
    paymentStatus: "refunded",
    paymentMethod: "PAYPAL",
    total: 300,
    amountPaid: 300,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-TR",
    paymentPaidAt: new Date(),
  });
  assert.equal(r.netAmount, 0);
  assert.equal(r.isConfirmedSale, true);
});

test("11. pago confirmado un día después — accountingPaidAt usa captura", () => {
  const paidAt = new Date("2026-12-09T15:00:00Z");
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "CASH",
    total: 150,
    amountPaid: 150,
    paidAt,
  });
  assert.equal(r.isConfirmedSale, true);
  assert.equal(r.accountingPaidAt?.toISOString(), paidAt.toISOString());
});

test("12. efectivo confirmado manualmente", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "CASH",
    total: 80,
    amountPaid: 80,
    paidAt: new Date(),
  });
  assert.equal(r.classification, "confirmed");
  assert.equal(r.netPending, false);
  assert.equal(r.netAmount, 80);
});

test("13. transferencia unpaid → pending", () => {
  const r = classifySale({
    paymentStatus: "unpaid",
    paymentMethod: "TRANSFER",
    total: 400,
  });
  assert.equal(r.classification, "pending");
});

test("14. comisión PayPal disponible", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 1000,
    amountPaid: 1000,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-FEE",
    paymentPaidAt: new Date(),
    paypalFee: 35.5,
    netAmount: 964.5,
  });
  assert.equal(r.netPending, false);
  assert.equal(r.netAmount, 964.5);
});

test("15. comisión no disponible → netPending", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 1000,
    amountPaid: 1000,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-NOFEE",
    paymentPaidAt: new Date(),
  });
  assert.equal(r.netPending, true);
  assert.equal(r.netAmount, null);
});

test("16. captura confirmada e inventario pendiente — sigue siendo venta", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "PAYPAL",
    total: 220,
    amountPaid: 220,
    paymentEnvironment: "live",
    providerPaymentId: "CAP-INV",
    paymentPaidAt: new Date(),
  });
  assert.equal(r.isConfirmedSale, true);
});

test("17-20. fechas CDMX y ticket/piezas sobre confirmadas", () => {
  const day = "2026-12-09";
  assert.equal(mexicoDayStart(day).toISOString(), "2026-12-09T06:00:00.000Z");
  assert.equal(mexicoDayEndExclusive(day).toISOString(), "2026-12-10T06:00:00.000Z");
  assert.match(mexicoDateString(new Date("2026-12-09T18:00:00Z")), /^\d{4}-\d{2}-\d{2}$/);

  const sales = [
    classifySale({
      paymentStatus: "paid",
      paymentMethod: "CASH",
      total: 100,
      amountPaid: 100,
      paidAt: new Date(),
    }),
    classifySale({
      paymentStatus: "unpaid",
      paymentMethod: "PAYPAL",
      total: 999,
    }),
    classifySale({
      paymentStatus: "paid",
      paymentMethod: "TERMINAL",
      total: 200,
      amountPaid: 200,
      paidAt: new Date(),
    }),
  ];
  const confirmed = sales.filter((s) => s.isConfirmedSale);
  assert.equal(confirmed.length, 2);
  const gross = confirmed.reduce((sum, s) => sum + s.grossAmount, 0);
  assert.equal(gross, 300);
  assert.equal(gross / confirmed.length, 150);
});

test("partially_paid no infla ventas", () => {
  const r = classifySale({
    paymentStatus: "partially_paid",
    paymentMethod: "TRANSFER",
    total: 500,
    amountPaid: 100,
    paidAt: new Date(),
  });
  assert.equal(r.isConfirmedSale, false);
  assert.equal(r.classification, "reconcile");
});

test("Mercado Pago live con evidencia", () => {
  const r = classifySale({
    paymentStatus: "paid",
    paymentMethod: "MERCADO_PAGO",
    total: 350,
    amountPaid: 350,
    paymentEnvironment: "live",
    providerPaymentId: "mp-123",
    paymentPaidAt: new Date(),
  });
  assert.equal(r.isConfirmedSale, true);
});
