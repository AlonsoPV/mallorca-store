import assert from "node:assert/strict";
import test from "node:test";
import {
  clearLegacyGuestOrderUrl,
  LAST_GUEST_ORDER_KEY,
  readLastGuestOrderUrl,
  rememberGuestOrderUrl,
  type StorageLike,
} from "./guest-order-storage.ts";

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

test("keeps a guest receipt link only for the current browser tab", () => {
  const session = memoryStorage();
  const persistent = memoryStorage();
  persistent.setItem(LAST_GUEST_ORDER_KEY, "/old-order/old-token");

  assert.equal(
    rememberGuestOrderUrl("/pedido/order-id/guest-token", session, persistent),
    true,
  );
  assert.equal(
    readLastGuestOrderUrl(session),
    "/pedido/order-id/guest-token",
  );
  assert.equal(persistent.getItem(LAST_GUEST_ORDER_KEY), null);
});

test("removes a legacy persistent receipt link on checkout", () => {
  const persistent = memoryStorage();
  persistent.setItem(LAST_GUEST_ORDER_KEY, "/old-order/old-token");

  clearLegacyGuestOrderUrl(persistent);

  assert.equal(persistent.getItem(LAST_GUEST_ORDER_KEY), null);
});
