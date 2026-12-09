import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideFinanceSyncWrite,
  parseSellerReceivableBreakdown,
  receivablePatchFromBreakdown,
} from "./receivable-breakdown.ts";

describe("parseSellerReceivableBreakdown", () => {
  it("returns null fee/net when breakdown is absent (never invents zeros)", () => {
    const parsed = parseSellerReceivableBreakdown({
      id: "CAP-1",
      amount: { value: "700.00", currency_code: "MXN" },
    });
    assert.equal(parsed.raw, null);
    assert.equal(parsed.paypalFee, null);
    assert.equal(parsed.netAmount, null);
    assert.equal(parsed.grossAmount, null);
  });

  it("parses gross, fee and net from seller_receivable_breakdown", () => {
    const parsed = parseSellerReceivableBreakdown({
      id: "CAP-2",
      seller_receivable_breakdown: {
        gross_amount: { value: "700.00", currency_code: "MXN" },
        paypal_fee: { value: "28.70", currency_code: "MXN" },
        net_amount: { value: "671.30", currency_code: "MXN" },
        platform_fees: [{ amount: { value: "1.00", currency_code: "MXN" } }],
      },
    });
    assert.equal(parsed.grossAmount, 700);
    assert.equal(parsed.paypalFee, 28.7);
    assert.equal(parsed.netAmount, 671.3);
    assert.equal(parsed.currency, "MXN");
    assert.equal(parsed.platformFees.length, 1);
    assert.equal(parsed.platformFees[0]?.amount, 1);
    assert.ok(parsed.raw);
  });
});

describe("receivablePatchFromBreakdown", () => {
  it("maps source and syncedAt without coercing missing amounts to 0", () => {
    const patch = receivablePatchFromBreakdown(
      {
        grossAmount: null,
        paypalFee: null,
        netAmount: null,
        currency: null,
        platformFees: [],
        otherCharges: [],
        raw: { paypal_fee: { value: "x" } },
      },
      "admin_sync",
      new Date("2026-12-09T00:00:00.000Z"),
    );
    assert.equal(patch.paypalFee, null);
    assert.equal(patch.netAmount, null);
    assert.equal(patch.receivableSource, "admin_sync");
  });
});

describe("decideFinanceSyncWrite", () => {
  it("rejects capture id mismatch", () => {
    const decision = decideFinanceSyncWrite({
      storeCaptureId: "A",
      storeAmountPaid: 700,
      storeCurrency: "MXN",
      storeEnvironment: "live",
      paypalCaptureId: "B",
      paypalAmount: 700,
      paypalCurrency: "MXN",
      paypalEnvironment: "live",
      paypalCaptureStatus: "COMPLETED",
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.code, "CAPTURE_ID_MISMATCH");
  });

  it("rejects environment mismatch", () => {
    const decision = decideFinanceSyncWrite({
      storeCaptureId: "A",
      storeAmountPaid: 700,
      storeCurrency: "MXN",
      storeEnvironment: "live",
      paypalCaptureId: "A",
      paypalAmount: 700,
      paypalCurrency: "MXN",
      paypalEnvironment: "sandbox",
      paypalCaptureStatus: "COMPLETED",
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.code, "ENVIRONMENT_MISMATCH");
  });

  it("rejects amount mismatch", () => {
    const decision = decideFinanceSyncWrite({
      storeCaptureId: "A",
      storeAmountPaid: 700,
      storeCurrency: "MXN",
      storeEnvironment: "live",
      paypalCaptureId: "A",
      paypalAmount: 699,
      paypalCurrency: "MXN",
      paypalEnvironment: "live",
      paypalCaptureStatus: "COMPLETED",
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.code, "AMOUNT_MISMATCH");
  });

  it("rejects non-completed capture", () => {
    const decision = decideFinanceSyncWrite({
      storeCaptureId: "A",
      storeAmountPaid: 700,
      storeCurrency: "MXN",
      storeEnvironment: "live",
      paypalCaptureId: "A",
      paypalAmount: 700,
      paypalCurrency: "MXN",
      paypalEnvironment: "live",
      paypalCaptureStatus: "PENDING",
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.code, "CAPTURE_NOT_COMPLETED");
  });

  it("accepts matching completed live capture", () => {
    const decision = decideFinanceSyncWrite({
      storeCaptureId: "A",
      storeAmountPaid: 700,
      storeCurrency: "MXN",
      storeEnvironment: "live",
      paypalCaptureId: "A",
      paypalAmount: 700,
      paypalCurrency: "MXN",
      paypalEnvironment: "live",
      paypalCaptureStatus: "COMPLETED",
    });
    assert.equal(decision.ok, true);
  });
});
