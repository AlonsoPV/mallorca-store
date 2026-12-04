import assert from "node:assert/strict";
import test from "node:test";
import { assertDisposableTestDatabaseUrl, resolveIntegrationDatabaseUrl } from "./test-db-guard.mjs";

test("accepts localhost disposable URLs", () => {
  const r = assertDisposableTestDatabaseUrl(
    "postgresql://mallorca_test:x@127.0.0.1:5432/mallorca_test",
  );
  assert.equal(r.isLocal, true);
});

test("rejects remote production-like URLs without test db name", () => {
  assert.throws(
    () =>
      assertDisposableTestDatabaseUrl(
        "postgresql://u:p@ep-cool.neon.tech/neondb?sslmode=require",
      ),
    /BLOCKED/,
  );
});

test("accepts remote neon when database is mallorca_test", () => {
  assert.doesNotThrow(() =>
    assertDisposableTestDatabaseUrl(
      "postgresql://u:p@ep-cool.neon.tech/mallorca_test?sslmode=require",
    ),
  );
});

test("refuses DATABASE_URL fallback without TEST_DATABASE_URL", () => {
  assert.throws(
    () =>
      resolveIntegrationDatabaseUrl({
        DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/mallorca_test",
      }),
    /TEST_DATABASE_URL is missing/,
  );
});

test("accepts matching TEST_DATABASE_URL", () => {
  const url = "postgresql://u:p@127.0.0.1:5432/mallorca_test";
  assert.equal(
    resolveIntegrationDatabaseUrl({
      TEST_DATABASE_URL: url,
      DATABASE_URL: url,
    }),
    url,
  );
});
