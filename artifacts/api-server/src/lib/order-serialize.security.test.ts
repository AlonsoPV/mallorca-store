import assert from "node:assert/strict";
import test from "node:test";
import {
  serializeAdminOrder,
  serializeStorefrontOrderDetails,
} from "./order-serialize.ts";

const order = {
  id: "ord_sec_1",
  orderNumber: "M-SEC-1",
  guestAccessToken: "secret-token-value",
  status: "confirmed",
  paymentStatus: "unpaid",
  paymentMethod: "CASH_ON_PICKUP",
  paymentNote: "staff only note",
  fulfillmentMethod: "pickup" as const,
  scheduledStart: new Date("2026-12-03T18:00:00Z"),
  scheduledEnd: new Date("2026-12-03T18:30:00Z"),
  customerEmail: "cliente@example.com",
  customerName: "Cliente",
  customerPhone: "5550000000",
  deliveryAddress: null,
  customerNotes: "Sin nuez",
  productionNotes: "PRIVATE production",
  internalNotes: "PRIVATE internal",
  subtotal: 100,
  deliveryFee: 0,
  total: 100,
  availabilityOverride: true,
  overrideReason: "manager override",
  branchId: 1,
  createdByUserId: "user_staff",
  paidByUserId: "user_cashier",
};

const items = [
  {
    id: 1,
    productId: 10,
    variantId: null,
    sku: "SKU-1",
    name: "Pastel",
    variantLabel: null,
    quantity: 1,
    listUnitPrice: 100,
    unitPrice: 100,
    lineTotal: 100,
    promotionId: null,
  },
];

test("admin serializer keeps staff-only fields", () => {
  const admin = serializeAdminOrder(order, items, "Lomas");
  assert.equal(admin.guestAccessToken, "secret-token-value");
  assert.equal(admin.internalNotes, "PRIVATE internal");
  assert.equal(admin.productionNotes, "PRIVATE production");
  assert.equal(admin.paymentNote, "staff only note");
});

test("storefront/guest serializer strips staff secrets and notes", () => {
  const publicOrder = serializeStorefrontOrderDetails(order, items, "Lomas");
  assert.equal("guestAccessToken" in publicOrder, false);
  assert.equal("internalNotes" in publicOrder, false);
  assert.equal("productionNotes" in publicOrder, false);
  assert.equal("paymentNote" in publicOrder, false);
  assert.equal("paidByUserId" in publicOrder, false);
  assert.equal("createdByUserId" in publicOrder, false);
  assert.equal("availabilityOverride" in publicOrder, false);
  assert.equal("overrideReason" in publicOrder, false);
  assert.equal(publicOrder.customerNotes, "Sin nuez");
  assert.equal(publicOrder.orderNumber, "M-SEC-1");
  assert.equal(publicOrder.total, 100);
});
