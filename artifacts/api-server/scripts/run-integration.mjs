import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveIntegrationDatabaseUrl, assertDisposableTestDatabaseUrl } from "./test-db-guard.mjs";

const requirePg = createRequire(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), "lib/db/package.json"));

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "../../..");
const apiRoot = path.resolve(root, "..");
// Keep bundle under api-server so Node can resolve workspace deps via packages=external.
const outDir = mkdtempSync(path.join(apiRoot, ".tmp-integration-"));

const entries = [
  {
    entry: path.join(apiRoot, "src/routes/admin-promotions.test.ts"),
    outfile: path.join(outDir, "mallorca-admin-promotions.test.cjs"),
  },
  {
    entry: path.join(apiRoot, "src/routes/branch-isolation.integration.test.ts"),
    outfile: path.join(outDir, "mallorca-branch-isolation.test.cjs"),
  },
  {
    entry: path.join(apiRoot, "src/routes/cart-access.integration.test.ts"),
    outfile: path.join(outDir, "mallorca-cart-access.test.cjs"),
  },
  {
    entry: path.join(apiRoot, "src/routes/rate-limit-distributed.integration.test.ts"),
    outfile: path.join(outDir, "mallorca-rate-limit-distributed.test.cjs"),
  },
  {
    entry: path.join(apiRoot, "src/routes/paypal-isolation.integration.test.ts"),
    outfile: path.join(outDir, "mallorca-paypal-isolation.test.cjs"),
  },
  {
    entry: path.join(apiRoot, "src/routes/payment-link.integration.test.ts"),
    outfile: path.join(outDir, "mallorca-payment-link.test.cjs"),
  },
];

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

async function startEmbeddedPostgres() {
  const EmbeddedPostgres = (await import("embedded-postgres")).default;
  const port = await freePort();
  const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-pg-"));
  const password = `test_${process.pid}_${Date.now()}`;
  const pg = new EmbeddedPostgres({
    databaseDir,
    user: "mallorca_test",
    password,
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
  });
  await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase("mallorca_test");
  } catch {
    // database may already exist on reuse
  }
  const url = `postgresql://mallorca_test:${encodeURIComponent(password)}@127.0.0.1:${port}/mallorca_test?embedded_test=1`;
  assertDisposableTestDatabaseUrl(url);
  return {
    url,
    stop: async () => {
      try {
        await pg.stop();
      } finally {
        rmSync(databaseDir, { recursive: true, force: true });
      }
    },
  };
}

function pushSchema(databaseUrl) {
  const result = spawnSync(
    "pnpm",
    ["--filter", "@workspace/db", "run", "push-force"],
    {
      cwd: repoRoot,
      stdio: "inherit",
      shell: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl },
    },
  );
  if (result.status !== 0) {
    throw new Error("Schema push failed for disposable test database");
  }
}

async function applySqlMigrations(databaseUrl) {
  const migrations = [
    path.join(repoRoot, "lib/db/migrations/011_cart_access_token.sql"),
    path.join(repoRoot, "lib/db/migrations/012_payment_environment_tracking.sql"),
    path.join(repoRoot, "lib/db/migrations/013_payment_link_tokens.sql"),
    path.join(repoRoot, "lib/db/migrations/014_payment_link_notifications.sql"),
  ];
  const pg = requirePg("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const file of migrations) {
      if (existsSync(file)) {
        await client.query(readFileSync(file, "utf8"));
      }
    }
  } finally {
    await client.end();
  }
}

function bundleTests() {
  for (const item of entries) {
    const build = spawnSync(
      "esbuild",
      [
        item.entry,
        "--bundle",
        "--platform=node",
        "--format=cjs",
        // pdfkit resolves ICC assets via relative URL; keep it external.
        "--external:pdfkit",
        "--external:fontkit",
        "--external:linebreak",
        "--external:png-js",
        `--outfile=${item.outfile}`,
      ],
      { stdio: "inherit", shell: true, cwd: apiRoot },
    );
    if (build.status !== 0) process.exit(build.status ?? 1);
  }
}

async function main() {
  let stopEmbedded = null;
  let databaseUrl = null;

  try {
    databaseUrl = resolveIntegrationDatabaseUrl(process.env);
  } catch (error) {
    console.error(String(error?.message || error));
    process.exit(2);
  }

  if (!databaseUrl) {
    const auto =
      process.env.MALLORCA_EMBEDDED_TEST_DB === "0"
        ? false
        : process.env.MALLORCA_EMBEDDED_TEST_DB === "1" || process.env.CI !== "true";
    if (!auto) {
      console.error(
        [
          "BLOCKED: TEST_DATABASE_URL unset.",
          "Options:",
          "  1) docker compose -f docker-compose.test.yml up -d",
          "     set TEST_DATABASE_URL=postgresql://mallorca_test:mallorca_test@127.0.0.1:55432/mallorca_test",
          "  2) MALLORCA_EMBEDDED_TEST_DB=1 (local embedded Postgres)",
          "  3) GitHub Actions postgres service (see security-ci.yml)",
        ].join("\n"),
      );
      process.exit(2);
    }
    console.log("Starting embedded disposable Postgres for integration tests...");
    const embedded = await startEmbeddedPostgres();
    databaseUrl = embedded.url;
    stopEmbedded = embedded.stop;
  }

  process.env.TEST_DATABASE_URL = databaseUrl;
  process.env.DATABASE_URL = databaseUrl;

  try {
    pushSchema(databaseUrl);
    await applySqlMigrations(databaseUrl);
    bundleTests();

    // Run each suite in its own process so pool.end() in after hooks cannot
    // poison sibling files that share @workspace/db's module-level pool.
    let failed = 0;
    for (const item of entries) {
      const run = spawnSync("node", ["--test", item.outfile], {
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_URL: databaseUrl,
          TEST_DATABASE_URL: databaseUrl,
          LOCAL_DEV_AUTH: "false",
        },
        shell: true,
        cwd: apiRoot,
      });
      if ((run.status ?? 1) !== 0) failed = run.status ?? 1;
    }
    process.exitCode = failed;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    if (stopEmbedded) await stopEmbedded();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
