#!/usr/bin/env node
/**
 * Local/CI security release gate. Never uses production DB.
 * Exit 0 only when all required steps pass.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const pnpmCmd = isWin ? "pnpm.cmd" : "pnpm";

function run(label, command, args, env = {}, { shell = false } = {}) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell,
    env: { ...process.env, ...env },
  });
  if ((result.status ?? 1) !== 0) {
    console.error(`FAIL: ${label}`);
    process.exit(result.status ?? 1);
  }
  console.log(`PASS: ${label}`);
}

function runNode(label, script, env = {}) {
  // Never shell:true with process.execPath — breaks on "Program Files".
  run(label, process.execPath, [script], env, { shell: false });
}

function runPnpm(label, args, env = {}) {
  run(label, pnpmCmd, args, env, { shell: isWin });
}

console.log("security:release-gate starting", { cwd: root, platform: process.platform });

runNode("preflight", path.join(root, "scripts/security-preflight.mjs"));

if (existsSync(path.join(root, "pnpm-lock.yaml"))) {
  // --ignore-scripts: Windows hosts often lack `sh` for the workspace preinstall guard.
  runPnpm("frozen lockfile install check", [
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
  ]);
}

runNode("secret scan", path.join(root, "scripts/security-secret-scan.mjs"));

runPnpm("prod audit (0 high/critical)", ["audit", "--prod"]);

runPnpm("typecheck", ["run", "typecheck"]);

runPnpm("unit API", ["--filter", "@workspace/api-server", "run", "test:unit"]);
runPnpm("unit SPA", ["--filter", "@workspace/mallorca-ecommerce", "run", "test"]);

const integrationEnv =
  process.env.TEST_DATABASE_URL?.trim()
    ? { MALLORCA_EMBEDDED_TEST_DB: process.env.MALLORCA_EMBEDDED_TEST_DB || "0" }
    : { MALLORCA_EMBEDDED_TEST_DB: "1" };

runPnpm(
  "integration API",
  ["--filter", "@workspace/api-server", "run", "test:integration"],
  integrationEnv,
);

runPnpm("migration 011", ["--filter", "@workspace/api-server", "run", "test:migration-011"]);
runPnpm("migration 012", ["--filter", "@workspace/api-server", "run", "test:migration-012"]);
runPnpm("privilege verify", ["--filter", "@workspace/api-server", "run", "test:privilege-verify"]);

runPnpm("build API", ["--filter", "@workspace/api-server", "run", "build"]);
runPnpm(
  "build SPA",
  ["--filter", "@workspace/mallorca-ecommerce", "run", "build"],
  { PORT: "19488", BASE_PATH: "/" },
);

runPnpm("serve-prod header smoke", [
  "--filter",
  "@workspace/mallorca-ecommerce",
  "run",
  "smoke:headers",
]);

console.log("\nsecurity:release-gate PASS");
console.log(
  JSON.stringify(
    {
      dictamen: {
        codeReviewMerge: "GO (local gate exit 0)",
        stagingProdExternal: "CONDITIONAL / NO-GO until Ops: secrets, Neon verify, live headers, authorized CI push",
        remoteCi: "NOT VERIFIED without authorized push",
      },
    },
    null,
    2,
  ),
);
