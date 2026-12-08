import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyPaymentLinkGatewayStatus,
  decidePaymentLinkEligibility,
} from "./payment-link-eligibility.ts";

const base = {
  status: "pending_payment",
  paymentStatus: "unpaid",
  total: 480,
  productionLiveReady: true,
};

describe("decidePaymentLinkEligibility", () => {
  it("allows an unpaid order when PayPal Live is ready", () => {
    const result = decidePaymentLinkEligibility(base);
    assert.equal(result.allowSend, true);
    assert.equal(result.code, "eligible");
    assert.equal(result.reuseSandboxLink, false);
  });

  it("blocks paid, cancelled and refunded orders", () => {
    assert.equal(decidePaymentLinkEligibility({ ...base, paymentStatus: "paid" }).code, "paid");
    assert.equal(decidePaymentLinkEligibility({ ...base, status: "cancelled" }).code, "cancelled");
    assert.equal(
      decidePaymentLinkEligibility({ ...base, paymentStatus: "refunded" }).code,
      "refunded",
    );
  });

  it("blocks invalid amounts and snapshot mismatches", () => {
    assert.equal(decidePaymentLinkEligibility({ ...base, total: 0 }).code, "invalid_amount");
    assert.equal(
      decidePaymentLinkEligibility({ ...base, snapshotAmount: 500 }).code,
      "requires_reconciliation",
    );
  });

  it("blocks send when Live is not ready", () => {
    const result = decidePaymentLinkEligibility({ ...base, productionLiveReady: false });
    assert.equal(result.allowSend, false);
    assert.equal(result.code, "live_not_ready");
  });

  it("treats historical sandbox as eligible for a new recovery link, never reuse", () => {
    const result = decidePaymentLinkEligibility({
      ...base,
      paymentEnvironment: "sandbox",
      paymentLinkUrl: "https://www.sandbox.paypal.com/checkoutnow?token=SBX123",
    });
    assert.equal(result.allowSend, true);
    assert.equal(result.reuseSandboxLink, false);
  });

  it("allows Live recovery for sandbox historical even with unknown gateway status", () => {
    const result = decidePaymentLinkEligibility({
      ...base,
      paymentStatus: "processing",
      paymentEnvironment: "sandbox",
      gatewayStatus: "unknown",
    });
    assert.equal(result.allowSend, true);
    assert.equal(result.code, "eligible");
    assert.equal(result.reuseSandboxLink, false);
  });

  it("requires reconciliation for pending capture or unknown gateway status", () => {
    assert.equal(
      decidePaymentLinkEligibility({ ...base, gatewayStatus: "capture_pending" }).code,
      "requires_reconciliation",
    );
    assert.equal(
      decidePaymentLinkEligibility({ ...base, gatewayStatus: "unknown" }).code,
      "requires_reconciliation",
    );
    assert.equal(
      decidePaymentLinkEligibility({ ...base, gatewayStatus: "paid" }).code,
      "paid",
    );
    assert.equal(
      decidePaymentLinkEligibility({ ...base, gatewayStatus: "pending_reusable" }).code,
      "eligible",
    );
  });
});

describe("classifyPaymentLinkGatewayStatus", () => {
  it("maps paid, reusable, pending capture and unknown statuses", () => {
    assert.equal(classifyPaymentLinkGatewayStatus({ reconciledPaid: true }), "paid");
    assert.equal(
      classifyPaymentLinkGatewayStatus({
        payment: { status: "pending", rawStatus: "PAYER_ACTION_REQUIRED" },
      }),
      "pending_reusable",
    );
    assert.equal(
      classifyPaymentLinkGatewayStatus({ fetchErrorCode: "PAYMENT_CAPTURE_PENDING" }),
      "capture_pending",
    );
    assert.equal(
      classifyPaymentLinkGatewayStatus({ payment: { status: "unknown", rawStatus: "WEIRD" } }),
      "unknown",
    );
    assert.equal(classifyPaymentLinkGatewayStatus({}), "none");
  });
});
