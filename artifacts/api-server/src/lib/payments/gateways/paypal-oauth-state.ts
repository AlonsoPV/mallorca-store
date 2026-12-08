import { createHash } from "node:crypto";
import type { GatewayCredentials } from "./types.ts";

export type PayPalOAuthStatus = "untested" | "verified" | "mismatch";

const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const oauthStatusCache = new Map<string, "verified" | "mismatch">();

export function payPalOAuthFingerprint(credentials: GatewayCredentials): string | null {
  const clientId = credentials.publicKey?.trim() ?? "";
  const secret = credentials.secret?.trim() ?? "";
  if (!clientId || !secret) return null;
  const secretDigest = createHash("sha256").update(secret).digest("hex").slice(0, 12);
  return `${credentials.sandbox ? "sandbox" : "live"}:${clientId}:${secretDigest}`;
}

export function getPayPalOAuthStatus(credentials: GatewayCredentials): PayPalOAuthStatus {
  const key = payPalOAuthFingerprint(credentials);
  if (!key) return "untested";
  return oauthStatusCache.get(key) ?? "untested";
}

export function isPayPalOAuthMismatch(credentials: GatewayCredentials): boolean {
  return getPayPalOAuthStatus(credentials) === "mismatch";
}

export function setPayPalOAuthStatus(
  key: string,
  status: "verified" | "mismatch",
): void {
  oauthStatusCache.set(key, status);
}

export function getCachedPayPalToken(key: string): string | null {
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  return null;
}

export function setCachedPayPalToken(key: string, token: string, expiresInSeconds: number): void {
  tokenCache.set(key, {
    token,
    expiresAt: Date.now() + Math.max(30, expiresInSeconds - 60) * 1000,
  });
}

export function deleteCachedPayPalToken(key: string): void {
  tokenCache.delete(key);
}

export function clearPayPalTokenCache(): void {
  tokenCache.clear();
  oauthStatusCache.clear();
}
