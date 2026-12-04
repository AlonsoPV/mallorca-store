/**
 * Local Windows/dev helper: embedded Postgres + schema push + API start.
 * Does not use Neon/prod. Keeps PG alive until this process exits.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(root, "..");
const repoRoot = path.resolve(root, "../../..");

function loadEnvFile(filePath, into) {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in into)) into[key] = value;
  }
}

const fileEnv = { ...process.env };
loadEnvFile(path.join(apiRoot, ".env"), fileEnv);
loadEnvFile(path.join(repoRoot, ".env"), fileEnv);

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

const EmbeddedPostgres = (await import("embedded-postgres")).default;
const pgPort = await freePort();
const databaseDir = mkdtempSync(path.join(tmpdir(), "mallorca-local-"));
const password = `local_${process.pid}_${Date.now()}`;
const pg = new EmbeddedPostgres({
  databaseDir,
  user: "mallorca_local",
  password,
  port: pgPort,
  persistent: false,
  autoRehydrateSymlinks: true,
});

await pg.initialise();
await pg.start();
try {
  await pg.createDatabase("mallorca_local");
} catch {
  /* exists */
}

const databaseUrl = `postgresql://mallorca_local:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/mallorca_local`;
console.log(`Embedded Postgres listening on 127.0.0.1:${pgPort}`);

const push = spawnSync("pnpm", ["--filter", "@workspace/db", "run", "push-force"], {
  cwd: repoRoot,
  stdio: "inherit",
  shell: process.platform === "win32",
  env: {
    ...fileEnv,
    DATABASE_URL: databaseUrl,
    TEST_DATABASE_URL: databaseUrl,
  },
});
if (push.status !== 0) {
  await pg.stop();
  rmSync(databaseDir, { recursive: true, force: true });
  process.exit(push.status ?? 1);
}

// Always bind API to 8080 locally so Vite (19488) can proxy /api.
const apiPort = "8080";
const child = spawn(
  process.execPath,
  ["--enable-source-maps", path.join(apiRoot, "dist/index.mjs")],
  {
    cwd: apiRoot,
    stdio: "inherit",
    env: {
      ...fileEnv,
      NODE_ENV: "development",
      PORT: apiPort,
      DATABASE_URL: databaseUrl,
      LOCAL_DEV_AUTH: fileEnv.LOCAL_DEV_AUTH || "true",
      PUBLIC_APP_URL: "http://localhost:19488",
      STOREFRONT_PUBLIC_URL: "http://localhost:19488",
    },
  },
);

const shutdown = async () => {
  child.kill();
  try {
    await pg.stop();
  } finally {
    rmSync(databaseDir, { recursive: true, force: true });
  }
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
child.on("exit", async (code) => {
  try {
    await pg.stop();
  } finally {
    rmSync(databaseDir, { recursive: true, force: true });
  }
  process.exit(code ?? 1);
});
