/**
 * Disposable Postgres: migration 011 cart access_token — empty → apply,
 * legacy null backfill, idempotent re-apply, documented rollback.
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
  path.join(repoRoot, "lib/db/migrations/011_cart_access_token.sql"),
  "utf8",
);
const rollbackSql = readFileSync(
  path.join(repoRoot, "docs/security/sql/011_rollback_cart_access_token.sql"),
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
  const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-mig011-"));
  const password = `mig011_${process.pid}_${Date.now()}`;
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

test("011: schema without column → apply → non-null tokens; idempotent; rollback", async () => {
  await withDisposableClient(async (client) => {
    await client.query(`
      CREATE TABLE carts (
        id text PRIMARY KEY,
        branch_id integer NOT NULL DEFAULT 1,
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await client.query(`INSERT INTO carts (id) VALUES ('cart-legacy-a'), ('cart-legacy-b')`);

    const before = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'carts' AND column_name = 'access_token'`,
    );
    assert.equal(before.rowCount, 0);

    await client.query(migrationSql);
    const after = await client.query(
      `SELECT id, access_token FROM carts ORDER BY id`,
    );
    assert.equal(after.rowCount, 2);
    for (const row of after.rows) {
      assert.ok(row.access_token && String(row.access_token).trim().length >= 32);
    }
    const tokens = new Set(after.rows.map((r) => r.access_token));
    assert.equal(tokens.size, 2);

    await client.query(migrationSql);
    const again = await client.query(`SELECT count(*)::int AS n FROM carts WHERE access_token IS NULL OR btrim(access_token) = ''`);
    assert.equal(again.rows[0].n, 0);

    await client.query(`UPDATE carts SET access_token = NULL WHERE id = 'cart-legacy-a'`);
    await client.query(migrationSql);
    const backfilled = await client.query(`SELECT access_token FROM carts WHERE id = 'cart-legacy-a'`);
    assert.ok(backfilled.rows[0].access_token);

    await client.query(rollbackSql);
    const dropped = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'carts' AND column_name = 'access_token'`,
    );
    assert.equal(dropped.rowCount, 0);
  });
});
