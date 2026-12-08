#!/usr/bin/env node
/**
 * Starts serve-prod against dist (or a minimal fixture), curls HEAD /, asserts CSP headers.
 */
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProdStaticServer, DOCUMENT_SECURITY_HEADERS } from "./serve-prod.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const distPublic = path.resolve(root, "../dist/public");
const fixture = path.resolve(root, "../.tmp-header-smoke");

function ensureIndex() {
  const index = path.join(distPublic, "index.html");
  if (existsSync(index)) return { cleanup: false, dir: distPublic };
  mkdirSync(fixture, { recursive: true });
  writeFileSync(
    path.join(fixture, "index.html"),
    "<!doctype html><title>header-smoke</title>",
    "utf8",
  );
  // Temporarily point by copying path expectation — serve-prod uses fixed distPublic.
  // If dist missing, write into dist/public for smoke only.
  mkdirSync(distPublic, { recursive: true });
  writeFileSync(index, "<!doctype html><title>header-smoke</title>", "utf8");
  return { cleanup: true, dir: distPublic };
}

const required = [
  "content-security-policy",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "permissions-policy",
];

async function main() {
  const { cleanup } = ensureIndex();
  const server = createProdStaticServer();
  await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", resolve);
    server.on("error", reject);
  });
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { method: "HEAD" });
    const missing = required.filter((h) => !res.headers.get(h));
    const csp = res.headers.get("content-security-policy") || "";
    if (missing.length) {
      console.error("FAIL missing headers:", missing.join(", "));
      process.exitCode = 1;
      return;
    }
    if (!csp.includes("frame-ancestors 'none'")) {
      console.error("FAIL CSP missing frame-ancestors 'none'");
      process.exitCode = 1;
      return;
    }
    if (res.headers.get("x-content-type-options") !== "nosniff") {
      console.error("FAIL nosniff");
      process.exitCode = 1;
      return;
    }
    console.log(
      JSON.stringify(
        {
          status: "PASS",
          statusCode: res.status,
          cspHasFrameAncestors: true,
          expectedKeys: Object.keys(DOCUMENT_SECURITY_HEADERS),
        },
        null,
        2,
      ),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (cleanup) {
      try {
        rmSync(path.join(distPublic, "index.html"), { force: true });
      } catch {
        /* ignore */
      }
      rmSync(fixture, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
