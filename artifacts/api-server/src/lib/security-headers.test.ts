import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { securityHeaders } from "./security-headers.ts";

test("security headers include CSP, Permissions-Policy and no-store for admin", () => {
  const headers = new Map<string, string>();
  const req = {
    path: "/api/admin/orders",
    protocol: "https",
    get() {
      return "https";
    },
  } as unknown as Request;
  const res = {
    setHeader(name: string, value: string) {
      headers.set(name, value);
    },
  } as unknown as Response;
  let nextCalled = false;
  securityHeaders(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.match(String(headers.get("Content-Security-Policy")), /frame-ancestors 'none'/);
  assert.match(String(headers.get("Permissions-Policy")), /camera=\(\)/);
  assert.equal(headers.get("Cache-Control"), "no-store");
  assert.equal(headers.get("X-Frame-Options"), "DENY");
});
