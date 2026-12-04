import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "mallorca-password-reset-"));
const outfile = path.join(outDir, "mallorca-password-reset.test.cjs");
const entry = path.join(root, "../src/lib/password-reset.test.ts");

const build = spawnSync(
  "esbuild",
  [entry, "--bundle", "--platform=node", "--format=cjs", `--outfile=${outfile}`],
  { stdio: "inherit", shell: true },
);
if (build.status !== 0) process.exit(build.status ?? 1);

const run = spawnSync("node", ["--test", outfile], {
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "production" },
  shell: true,
});
process.exit(run.status ?? 1);
