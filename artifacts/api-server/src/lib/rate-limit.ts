import type { NextFunction, Request, Response } from "express";
import { lt, sql } from "drizzle-orm";
import { db, usernameLoginAttemptsTable } from "@workspace/db";
import { logger } from "./logger";
import { clearMemoryRateLimits, consumeRateLimit } from "./rate-limit-core";

export { clearMemoryRateLimits, consumeRateLimit };

let lastPrunedAt = 0;

/** Distributed limiter via Postgres (shared across Replit instances). */
export async function consumeRateLimitDb(
  key: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterMs: number }> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowMs);
  const bucketKey = `rl:${key}`;
  try {
    const [row] = await db
      .insert(usernameLoginAttemptsTable)
      .values({ key: bucketKey, attempts: 1, windowStartedAt: now })
      .onConflictDoUpdate({
        target: usernameLoginAttemptsTable.key,
        set: {
          attempts: sql`CASE WHEN ${usernameLoginAttemptsTable.windowStartedAt} <= ${cutoff} THEN 1 ELSE ${usernameLoginAttemptsTable.attempts} + 1 END`,
          windowStartedAt: sql`CASE WHEN ${usernameLoginAttemptsTable.windowStartedAt} <= ${cutoff} THEN ${now} ELSE ${usernameLoginAttemptsTable.windowStartedAt} END`,
        },
      })
      .returning({
        attempts: usernameLoginAttemptsTable.attempts,
        windowStartedAt: usernameLoginAttemptsTable.windowStartedAt,
      });

    if (now.getTime() - lastPrunedAt > 6 * 60 * 60 * 1000) {
      lastPrunedAt = now.getTime();
      void db
        .delete(usernameLoginAttemptsTable)
        .where(lt(usernameLoginAttemptsTable.windowStartedAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)))
        .catch((error) => logger.warn({ error }, "Unable to prune rate limit buckets"));
    }

    const attempts = row?.attempts ?? 1;
    const started = row?.windowStartedAt?.getTime?.() ?? now.getTime();
    const retryAfterMs = Math.max(0, started + windowMs - now.getTime());
    return { allowed: attempts <= max, retryAfterMs: retryAfterMs || windowMs };
  } catch (error) {
    logger.warn({ error, key: bucketKey }, "DB rate limit unavailable; denying sensitive request");
    // Fail-closed for sensitive endpoints when DB rate limit cannot run.
    return { allowed: false, retryAfterMs: windowMs };
  }
}

export function rateLimit({
  name,
  windowMs,
  max,
  distributed = true,
}: {
  name: string;
  windowMs: number;
  max: number;
  /** When true (default), use Postgres-backed buckets. */
  distributed?: boolean;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${name}:${ip}`;
    const finish = (result: { allowed: boolean; retryAfterMs: number }) => {
      if (!result.allowed) {
        res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1000) || 1));
        res.status(429).json({ error: "Demasiados intentos. Intenta de nuevo más tarde." });
        return;
      }
      next();
    };
    if (!distributed) {
      finish(consumeRateLimit(key, max, windowMs));
      return;
    }
    void consumeRateLimitDb(key, max, windowMs)
      .then(finish)
      .catch(() => finish({ allowed: false, retryAfterMs: windowMs }));
  };
}
