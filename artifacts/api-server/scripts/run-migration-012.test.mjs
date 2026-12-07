/**
 * Disposable Postgres: migration 012 order_payments.environment tracking —
 * empty -> apply -> legacy NULL preserved + check constraint enforced; idempotent; rollback.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { assertDisposableTestDatabaseUrl } from "./test-db-guard.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "../../..");
const require = createRequire(path.join(repoRoot, "lib/db/package.json"));
const pg = require("pg");

const migrationSql = readFileSync(
  path.join(repoRoot, "lib/db/migrations/012_payment_environment_tracking.sql"),
  "utf8",
);
const rollbackSql = readFileSync(
  path.join(repoRoot, "docs/security/sql/012_rollback_payment_environment_tracking.sql"),
  "utf8",
);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

async function withDisposableClient(fn) {
  const EmbeddedPostgres = (await import("embedded-postgres")).default;
  const port = await freePort();
  const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-mig012-"));
  const password = `mig012_${process.pid}_${Date.now()}`;
  const server = new EmbeddedPostgres({
    databaseDir,
    user: "mallorca_test",
    password,
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
  });
  await server.initialise();
  await server.start();
  try {
    try {
      await server.createDatabase("mallorca_test");
    } catch {
      /* exists */
    }
    const url = `postgresql://mallorca_test:${encodeURIComponent(password)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
    assertDisposableTestDatabaseUrl(url);
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await fn(client);
    } finally {
      await client.end();
    }
  } finally {
    try {
      await server.stop();
    } finally {
      rmSync(databaseDir, { recursive: true, force: true });
    }
  }
}

test("012: adds nullable environment column with sandbox/live check, preserves legacy rows, idempotent, rollback", async () => {
  await withDisposableClient(async (client) => {
    await client.query(`
      CREATE TABLE order_payments (
        id serial PRIMARY KEY,
        order_id text NOT NULL,
        method text NOT NULL,
        provider text NOT NULL,
        amount numeric NOT NULL,
        currency text NOT NULL DEFAULT 'MXN',
        status text NOT NULL DEFAULT 'unpaid',
        provider_payment_id text,
        provider_checkout_id text,
        created_at timestamptz NOT NULL DEFAULT now(),
        paid_at timestamptz
      );
    `);
    await client.query(`
      INSERT INTO order_payments (order_id, method, provider, amount, status, provider_checkout_id)
      VALUES ('b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8', 'PAYPAL', 'PAYPAL', 250, 'processing', 'SBX123');
    `);

    const before = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'order_payments' AND column_name = 'environment'`,
    );
    assert.equal(before.rowCount, 0);

    await client.query(migrationSql);

    const legacy = await client.query(
      `SELECT order_id, environment FROM order_payments WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'`,
    );
    assert.equal(legacy.rowCount, 1);
    assert.equal(legacy.rows[0].environment, null);

    await client.query(`
      INSERT INTO order_payments (order_id, method, provider, amount, status, environment)
      VALUES ('ord-sbx', 'PAYPAL', 'PAYPAL', 100, 'processing', 'sandbox'),
             ('ord-live', 'PAYPAL', 'PAYPAL', 100, 'processing', 'live');
    `);

    await assert.rejects(
      () =>
        client.query(`
          INSERT INTO order_payments (order_id, method, provider, amount, status, environment)
          VALUES ('ord-bad', 'PAYPAL', 'PAYPAL', 100, 'processing', 'staging');
        `),
      (err) => err && err.code === "23514",
    );

    // Idempotent re-apply
    await client.query(migrationSql);
    const count = await client.query(`SELECT count(*)::int AS n FROM order_payments`);
    assert.equal(count.rows[0].n, 3);

    // Documented rollback
    await client.query(rollbackSql);
    const afterRollback = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'order_payments' AND column_name = 'environment'`,
    );
    assert.equal(afterRollback.rowCount, 0);
  });
});
