import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { serializeAdminOrder, serializeStorefrontOrderDetails } from "./order-serialize.ts";

describe("serializeStorefrontOrderDetails", () => {
  it("omits a null delivery snapshot so guest order Zod does not 500", () => {
    const payload = serializeStorefrontOrderDetails(
      {
        id: "ord_1",
        orderNumber: "M-TEST",
        guestAccessToken: "tok",
        orderSource: "STOREFRONT",
        status: "pending_payment",
        paymentStatus: "unpaid",
        paymentMethod: "PAYPAL",
        fulfillmentMethod: "pickup",
        scheduledStart: new Date("2026-10-23T18:00:00.000Z"),
        scheduledEnd: new Date("2026-10-23T18:30:00.000Z"),
        customerEmail: "a@b.c",
        customerName: "Ana",
        customerPhone: "555",
        deliveryAddress: null,
        deliveryAddressSnapshot: null,
        subtotal: "250" as unknown as number,
        deliveryFee: 0,
        total: "250" as unknown as number,
        amountPaid: 0,
        branchId: 1,
      },
      [
        {
          id: 1,
          productId: 6,
          variantId: null,
          sku: "PAN",
          name: "Panettone",
          variantLabel: undefined as unknown as null,
          quantity: 1,
          listUnitPrice: "355" as unknown as number,
          unitPrice: "250" as unknown as number,
          lineTotal: "250" as unknown as number,
          promotionId: null,
          manualLineItem: false,
        },
      ],
      "Lomas",
    );
    assert.equal(payload.deliveryAddressSnapshot, undefined);
    assert.equal(payload.total, 250);
    assert.equal(payload.items[0].unitPrice, 250);
    assert.equal(payload.items[0].variantLabel, null);
  });

  it("serializes the same pickup payload for admin order details", () => {
    const payload = serializeAdminOrder(
      {
        id: "ord_1",
        orderNumber: "M-TEST",
        guestAccessToken: "tok",
        status: "pending_payment",
        paymentStatus: "unpaid",
        fulfillmentMethod: "pickup",
        scheduledStart: new Date("2026-10-23T18:00:00.000Z"),
        scheduledEnd: new Date("2026-10-23T18:30:00.000Z"),
        customerEmail: "a@b.c",
        customerName: "Ana",
        customerPhone: "555",
        deliveryAddress: null,
        deliveryAddressSnapshot: null,
        subtotal: "250" as unknown as number,
        deliveryFee: 0,
        total: "250" as unknown as number,
        branchId: 1,
      },
      [],
    );
    assert.equal(payload.deliveryAddressSnapshot, undefined);
    assert.equal(payload.total, 250);
  });

  it("derives paymentEnvironment and paymentLinkIsSandbox safely for historical Sandbox and Live orders", () => {
    const base = {
      id: "b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8",
      orderNumber: "M-SBX-1",
      guestAccessToken: "tok",
      status: "pending_payment",
      paymentStatus: "processing",
      paymentMethod: "PAYPAL",
      fulfillmentMethod: "delivery" as const,
      scheduledStart: new Date("2026-10-23T18:00:00.000Z"),
      scheduledEnd: new Date("2026-10-23T18:30:00.000Z"),
      customerEmail: "a@b.c",
      customerName: "Ana",
      customerPhone: "555",
      deliveryAddress: "Calle 1",
      subtotal: 250,
      deliveryFee: 0,
      total: 250,
      branchId: 1,
    };

    const historicalSandbox = serializeAdminOrder(
      { ...base, paymentLinkUrl: "https://www.sandbox.paypal.com/checkoutnow?token=SBX123" },
      [],
      "Lomas",
      [],
      { providerCheckoutId: "SBX123", providerPaymentId: null, environment: null },
    );
    assert.equal(historicalSandbox.paymentLinkIsSandbox, true);
    assert.equal(historicalSandbox.paymentEnvironment, "sandbox");
    assert.equal(
      historicalSandbox.paymentLinkUrl,
      "https://www.sandbox.paypal.com/checkoutnow?token=SBX123",
    );

    const liveOrder = serializeAdminOrder(
      { ...base, paymentLinkUrl: "https://www.paypal.com/checkoutnow?token=LIVE123" },
      [],
      "Lomas",
      [],
      { providerCheckoutId: "LIVE123", providerPaymentId: null, environment: "live" },
    );
    assert.equal(liveOrder.paymentLinkIsSandbox, false);
    assert.equal(liveOrder.paymentEnvironment, "live");
  });

  it("exposes PayPal fee/net only when present and never invents zeros for unpaid/pending fee", () => {
    const base = {
      id: "ord-fee-1",
      orderNumber: "M-FEE-1",
      guestAccessToken: "tok",
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "PAYPAL",
      amountPaid: 700,
      paidAt: new Date("2026-12-09T12:00:00.000Z"),
      fulfillmentMethod: "pickup" as const,
      scheduledStart: new Date("2026-12-09T18:00:00.000Z"),
      scheduledEnd: new Date("2026-12-09T18:30:00.000Z"),
      customerEmail: "a@b.c",
      customerName: "Ana",
      customerPhone: "555",
      deliveryAddress: null,
      subtotal: 700,
      deliveryFee: 0,
      total: 700,
      branchId: 1,
    };

    const pendingFee = serializeAdminOrder(base, [], "Lomas", [], {
      providerCheckoutId: "CHK",
      providerPaymentId: "CAP",
      environment: "live",
      grossAmount: null,
      paypalFee: null,
      netAmount: null,
    });
    assert.equal(pendingFee.paymentFeePending, true);
    assert.equal(pendingFee.paymentPaypalFee, null);
    assert.equal(pendingFee.paymentNetAvailable, false);
    assert.equal(pendingFee.paymentNetAmount, null);

    const withFee = serializeAdminOrder(base, [], "Lomas", [], {
      providerCheckoutId: "CHK",
      providerPaymentId: "CAP",
      environment: "live",
      grossAmount: 700,
      paypalFee: 28.7,
      netAmount: 671.3,
      feeCurrency: "MXN",
      receivableSource: "admin_sync",
    });
    assert.equal(withFee.paymentFeePending, false);
    assert.equal(withFee.paymentPaypalFee, 28.7);
    assert.equal(withFee.paymentNetAvailable, true);
    assert.equal(withFee.paymentNetAmount, 671.3);
  });
});
