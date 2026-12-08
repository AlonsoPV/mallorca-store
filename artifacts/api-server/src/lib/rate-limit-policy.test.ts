import assert from "node:assert/strict";
import test from "node:test";
import { consumeRateLimit } from "./rate-limit-core.ts";

test("concurrent in-memory consumers respect max", async () => {
  const store = new Map();
  const now = 5_000;
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      Promise.resolve(consumeRateLimit("burst", 5, 1_000, now, store)),
    ),
  );
  assert.equal(results.filter((r) => r.allowed).length, 5);
  assert.equal(results.filter((r) => !r.allowed).length, 15);
});

test("window reset allows a fresh burst", () => {
  const store = new Map();
  for (let i = 0; i < 3; i++) {
    assert.equal(consumeRateLimit("w", 3, 100, 1_000, store).allowed, true);
  }
  assert.equal(consumeRateLimit("w", 3, 100, 1_000, store).allowed, false);
  assert.equal(consumeRateLimit("w", 3, 100, 1_100, store).allowed, true);
});
