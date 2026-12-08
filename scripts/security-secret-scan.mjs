#!/usr/bin/env node
/**
 * Lightweight working-tree secret pattern scan (not a substitute for gitleaks in CI).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const patterns = [
  "BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY",
  "AKIA[0-9A-Z]{16}",
  "sk_live_[0-9a-zA-Z]{20,}",
  "-----BEGIN PGP PRIVATE KEY BLOCK-----",
];

const exclude = [
  ":!**/node_modules/**",
  ":!**/.git/**",
  ":!**/dist/**",
  ":!**/.tmp*/**",
  ":!**/pnpm-lock.yaml",
  ":!**/docs/security/**",
  ":!**/*.md",
];

let findings = 0;
for (const pattern of patterns) {
  const result = spawnSync(
    "git",
    ["grep", "-nI", "-E", pattern, "--", ".", ...exclude],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status === 0 && result.stdout?.trim()) {
    findings += 1;
    console.error(`Pattern hit (${pattern}):\n${result.stdout.trim().slice(0, 2000)}`);
  }
}

if (findings) {
  console.error(`secret-scan FAIL (${findings} pattern groups)`);
  process.exit(1);
}
console.log(JSON.stringify({ status: "PASS", scanner: "git-grep-patterns", findings: 0 }, null, 2));
