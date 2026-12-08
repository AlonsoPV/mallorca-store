import assert from "node:assert/strict";
import test from "node:test";
import {
  INVENTORY_RECONCILIATION_REQUIRED,
  assertInventoryReadyForFulfillment,
  needsInventoryCommitRecovery,
} from "./inventory-commit-recovery-pure.ts";

test("needsInventoryCommitRecovery only when paid without commit stamp", () => {
  assert.equal(
    needsInventoryCommitRecovery({ paymentStatus: "paid", inventoryCommittedAt: null }),
    true,
  );
  assert.equal(
    needsInventoryCommitRecovery({
      paymentStatus: "paid",
      inventoryCommittedAt: new Date(),
    }),
    false,
  );
  assert.equal(
    needsInventoryCommitRecovery({ paymentStatus: "processing", inventoryCommittedAt: null }),
    false,
  );
});

test("assertInventoryReadyForFulfillment blocks ops while reconciliation pending", async () => {
  await assert.rejects(
    () =>
      assertInventoryReadyForFulfillment({
        id: "ord-1",
        paymentStatus: "paid",
        inventoryCommittedAt: null,
      }),
    (error: unknown) => {
      const err = error as { code?: string; httpStatus?: number };
      assert.equal(err.code, INVENTORY_RECONCILIATION_REQUIRED);
      assert.equal(err.httpStatus, 409);
      return true;
    },
  );
  await assertInventoryReadyForFulfillment({
    id: "ord-2",
    paymentStatus: "paid",
    inventoryCommittedAt: new Date(),
  });
});
