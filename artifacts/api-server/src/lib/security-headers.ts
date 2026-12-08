import type { NextFunction, Request, Response } from "express";

/**
 * API responses are JSON; keep CSP strict for the API origin.
 * The Vite SPA is served separately and should set its own document CSP at the edge.
 */
const API_CSP = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.setHeader("Content-Security-Policy", API_CSP);
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  const path = req.path || "";
  if (path.startsWith("/api/admin") || path.includes("/guest/orders/")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const forwarded = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const https = forwarded === "https" || req.protocol === "https";
  if (process.env.NODE_ENV === "production" && https) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}
