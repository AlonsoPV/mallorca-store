import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { assertDisposableTestDatabaseUrl } from "./test-db-guard.mjs";

const require = createRequire(path.join(repoRootPlaceholder(), "lib/db/package.json"));
const pg = require("pg");

function repoRootPlaceholder() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
}

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "../../..");
const sqlPath = path.join(repoRoot, "docs/security/sql/audit_db_privileges.sql");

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

async function main() {
  const EmbeddedPostgres = (await import("embedded-postgres")).default;
  const port = await freePort();
  const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-priv-"));
  const password = `audit_${process.pid}`;
  const pgServer = new EmbeddedPostgres({
    databaseDir,
    user: "mallorca_test",
    password,
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
  });
  await pgServer.initialise();
  await pgServer.start();
  try {
    await pgServer.createDatabase("mallorca_test");
  } catch {
    /* exists */
  }
  const url = `postgresql://mallorca_test:${encodeURIComponent(password)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
  assertDisposableTestDatabaseUrl(url);

  const { spawnSync } = await import("node:child_process");
  const push = spawnSync("pnpm", ["--filter", "@workspace/db", "run", "push-force"], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: true,
    env: { ...process.env, DATABASE_URL: url, TEST_DATABASE_URL: url },
  });
  if (push.status !== 0) throw new Error("schema push failed");

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const sql = readFileSync(sqlPath, "utf8");
    const statements = sql
      .split(/;\s*\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("--"));
    const findings = [];
    for (const statement of statements) {
      const result = await client.query(statement);
      findings.push({
        rows: result.rowCount,
        sample: result.rows.slice(0, 3),
        columns: result.fields?.map((f) => f.name),
      });
    }
    const role = await client.query(
      "SELECT current_user, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user",
    );
    const rls = await client.query(
      "SELECT count(*) FILTER (WHERE c.relrowsecurity) AS rls_on, count(*) AS tables FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'",
    );
    console.log(
      JSON.stringify(
        {
          environment: "embedded disposable mallorca_test",
          role: role.rows[0],
          rls: rls.rows[0],
          statementCount: findings.length,
          note: "Alternativa A: RLS off expected; app role must not be SUPERUSER/BYPASSRLS in production ops design.",
        },
        null,
        2,
      ),
    );
  } finally {
    await client.end();
    await pgServer.stop();
    rmSync(databaseDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
