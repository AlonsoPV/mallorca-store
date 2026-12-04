#!/usr/bin/env node
/**
 * Production-like static document server with real HTTP security headers.
 * Prefer this over bare static hosts when the platform allows a Node serve entry.
 * Replit artifact currently uses serve=static; keep this for local/CI smoke and
 * alternate deploys (VPS). Configure the same headers at the CDN/edge if static-only.
 */
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const distPublic = path.resolve(root, "../dist/public");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";

export const DOCUMENT_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Content-Security-Policy":
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self' https://*.clerk.accounts.dev https://*.clerk.com; img-src 'self' data: blob: https:; font-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com; connect-src 'self' https: wss:; frame-src 'self' https://*.clerk.accounts.dev https://*.clerk.com https://www.paypal.com https://www.sandbox.paypal.com https://*.mercadopago.com https://*.mercadolibre.com https://challenges.cloudflare.com; worker-src 'self' blob:;",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

function resolveFile(urlPath) {
  const decoded = decodeURIComponent((urlPath || "/").split("?")[0] || "/");
  const safe = path.normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(distPublic, safe === path.sep ? "index.html" : safe);
  if (!filePath.startsWith(distPublic)) return null;
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (existsSync(filePath) && statSync(filePath).isFile()) return filePath;
  // SPA fallback
  const index = path.join(distPublic, "index.html");
  return existsSync(index) ? index : null;
}

function applyHeaders(res, filePath) {
  for (const [k, v] of Object.entries(DOCUMENT_SECURITY_HEADERS)) {
    res.setHeader(k, v);
  }
  const ext = path.extname(filePath).toLowerCase();
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
  if (ext === ".html") {
    res.setHeader("Cache-Control", "no-store");
  } else {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  }
}

export function createProdStaticServer() {
  return createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      res.end();
      return;
    }
    const filePath = resolveFile(req.url || "/");
    if (!filePath) {
      res.writeHead(404, DOCUMENT_SECURITY_HEADERS);
      res.end("Not found");
      return;
    }
    applyHeaders(res, filePath);
    if (req.method === "HEAD") {
      res.writeHead(200);
      res.end();
      return;
    }
    res.writeHead(200);
    res.end(readFileSync(filePath));
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  if (!existsSync(path.join(distPublic, "index.html"))) {
    console.error(`Missing ${distPublic}/index.html — run pnpm --filter @workspace/mallorca-ecommerce build first`);
    process.exit(1);
  }
  const server = createProdStaticServer();
  server.listen(port, host, () => {
    console.log(`serve-prod listening on http://${host}:${port}`);
  });
}
