import assert from "node:assert/strict";
import test from "node:test";
import { webhookEventInsertResult } from "./webhook-event.ts";

test("webhook event insert result distinguishes duplicates", () => {
  assert.equal(webhookEventInsertResult(1), "applied");
  assert.equal(webhookEventInsertResult(0), "duplicate_event");
});

/**
 * Simulates unique-constraint concurrency: only the first insert "wins";
 * later callers must treat 0 rows as duplicate and skip re-settlement.
 */
test("concurrent webhook inserts collapse to one applied event", async () => {
  const seen = new Set<string>();
  async function remember(eventKey: string): Promise<"applied" | "duplicate_event"> {
    // emulate INSERT … ON CONFLICT DO NOTHING RETURNING
    if (seen.has(eventKey)) return webhookEventInsertResult(0);
    seen.add(eventKey);
    return webhookEventInsertResult(1);
  }

  const key = "mp:req-1:payment-9";
  const results = await Promise.all([
    remember(key),
    remember(key),
    remember(key),
    remember(key),
  ]);

  assert.equal(results.filter((r) => r === "applied").length, 1);
  assert.equal(results.filter((r) => r === "duplicate_event").length, 3);
  assert.equal(seen.size, 1);
});
