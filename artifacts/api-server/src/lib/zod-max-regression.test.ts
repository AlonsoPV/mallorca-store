import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

test("Zod 4.6.6+ rejects oversized arrays before element parse when .max() is set", () => {
  const schema = z.array(z.string()).max(3);
  const huge = Array.from({ length: 50_000 }, () => 1);
  const started = Date.now();
  const result = schema.safeParse(huge);
  const elapsed = Date.now() - started;
  assert.equal(result.success, false);
  assert.ok(elapsed < 2_000, `expected early reject, took ${elapsed}ms`);
  assert.ok((result.error?.issues.length ?? 0) <= 5);
});
