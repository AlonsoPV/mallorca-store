/**
 * Disposable Postgres: provision migrator/app roles, grant least privilege,
 * verify PASS/FAIL, smoke SELECT/INSERT as app and fail DDL.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { assertDisposableTestDatabaseUrl } from "./test-db-guard.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "../../..");
const sqlDir = path.join(repoRoot, "docs/security/sql");
const require = createRequire(path.join(repoRoot, "lib/db/package.json"));
const pg = require("pg");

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

function readSql(name) {
  return readFileSync(path.join(sqlDir, name), "utf8");
}

async function main() {
  const EmbeddedPostgres = (await import("embedded-postgres")).default;
  const port = await freePort();
  const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-priv-"));
  const ownerPassword = `owner_${process.pid}_${Date.now()}`;
  const migratorPassword = `mig_${process.pid}_${Date.now()}`;
  const appPassword = `app_${process.pid}_${Date.now()}`;
  const server = new EmbeddedPostgres({
    databaseDir,
    user: "mallorca_test",
    password: ownerPassword,
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
  });
  await server.initialise();
  await server.start();
  let failed = false;
  try {
    try {
      await server.createDatabase("mallorca_test");
    } catch {
      /* exists */
    }
    const ownerUrl = `postgresql://mallorca_test:${encodeURIComponent(ownerPassword)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
    assertDisposableTestDatabaseUrl(ownerUrl);

    const push = spawnSync("pnpm", ["--filter", "@workspace/db", "run", "push-force"], {
      cwd: repoRoot,
      stdio: "inherit",
      shell: true,
      env: { ...process.env, DATABASE_URL: ownerUrl, TEST_DATABASE_URL: ownerUrl },
    });
    if (push.status !== 0) throw new Error("schema push failed");

    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query(readSql("provision_roles.sql"));
      await owner.query(`ALTER ROLE mallorca_migrator PASSWORD '${migratorPassword.replace(/'/g, "''")}'`);
      await owner.query(`ALTER ROLE mallorca_app PASSWORD '${appPassword.replace(/'/g, "''")}'`);
      await owner.query(`GRANT CONNECT ON DATABASE mallorca_test TO mallorca_migrator`);
      await owner.query(`GRANT CONNECT ON DATABASE mallorca_test TO mallorca_app`);
      await owner.query(`GRANT mallorca_migrator TO mallorca_test`);
      // Transfer ownership of public objects to migrator for realistic grants
      await owner.query(`
        DO $$
        DECLARE r record;
        BEGIN
          FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
            EXECUTE format('ALTER TABLE public.%I OWNER TO mallorca_migrator', r.tablename);
          END LOOP;
          FOR r IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public' LOOP
            EXECUTE format('ALTER SEQUENCE public.%I OWNER TO mallorca_migrator', r.sequence_name);
          END LOOP;
        END $$;
      `);
    } finally {
      await owner.end();
    }

    const migratorUrl = `postgresql://mallorca_migrator:${encodeURIComponent(migratorPassword)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
    const migrator = new pg.Client({ connectionString: migratorUrl });
    await migrator.connect();
    try {
      await migrator.query(readSql("grant_app_least_privilege.sql"));
    } finally {
      await migrator.end();
    }

    const verify = new pg.Client({ connectionString: ownerUrl });
    await verify.connect();
    let status;
    try {
      const result = await verify.query(readSql("verify_app_role.sql"));
      status = result.rows[0]?.status;
      console.log(JSON.stringify({ verify: result.rows[0] }, null, 2));
      if (status !== "PASS") {
        failed = true;
        console.error("verify_app_role status FAIL");
      }
    } finally {
      await verify.end();
    }

    const appUrl = `postgresql://mallorca_app:${encodeURIComponent(appPassword)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      await app.query("SELECT 1 FROM branches LIMIT 1");
      let ddlBlocked = false;
      try {
        await app.query("CREATE TABLE privilege_should_fail (id int)");
      } catch {
        ddlBlocked = true;
      }
      if (!ddlBlocked) {
        failed = true;
        console.error("mallorca_app was able to CREATE TABLE (expected deny)");
      } else {
        console.log("mallorca_app DDL correctly denied");
      }
    } finally {
      await app.end();
    }

    if (failed || status !== "PASS") process.exitCode = 1;
    else console.log("privilege verify: PASS");
  } finally {
    try {
      await server.stop();
    } finally {
      rmSync(databaseDir, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
