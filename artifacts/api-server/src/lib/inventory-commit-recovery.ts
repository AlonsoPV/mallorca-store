import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  inventoryAlertsTable,
  inventoryReservationsTable,
  orderItemsTable,
  ordersTable,
  pool,
} from "@workspace/db";
import { commitOrderReservations } from "./inventory-hold.ts";
import { logger } from "./logger.ts";
import { writeOrderAudit } from "./order-audit.ts";
import { pgCode } from "./pg-code.ts";

import {
  assertInventoryReadyForFulfillment,
  INVENTORY_RECONCILIATION_REQUIRED,
  needsInventoryCommitRecovery,
} from "./inventory-commit-recovery-pure.ts";

export const INVENTORY_COMMIT_WORKER_INTERVAL_MS = 30_000;
export {
  assertInventoryReadyForFulfillment,
  INVENTORY_RECONCILIATION_REQUIRED,
  needsInventoryCommitRecovery,
};

function jobId(): string {
  return randomBytes(16).toString("hex");
}

export async function ensureInventoryCommitJobsSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS inventory_commit_jobs (
      id text PRIMARY KEY,
      order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'pending',
      attempts integer NOT NULL DEFAULT 0,
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      first_attempt_at timestamptz,
      completed_at timestamptz,
      last_error text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS inventory_commit_jobs_order_unique
      ON inventory_commit_jobs (order_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS inventory_commit_jobs_due_idx
      ON inventory_commit_jobs (status, next_attempt_at)
  `);
}

export async function enqueueInventoryCommitJob(orderId: string, lastError?: string | null): Promise<void> {
  await ensureInventoryCommitJobsSchema();
  try {
    await pool.query(
      `INSERT INTO inventory_commit_jobs (id, order_id, status, attempts, next_attempt_at, last_error)
       VALUES ($1, $2, 'pending', 0, now(), $3)
       ON CONFLICT (order_id) DO UPDATE SET
         status = 'pending',
         next_attempt_at = now(),
         last_error = EXCLUDED.last_error,
         completed_at = NULL`,
      [jobId(), orderId, lastError?.slice(0, 200) ?? null],
    );
  } catch (error) {
    logger.error(
      { orderId, pgCode: pgCode(error), message: error instanceof Error ? error.message.slice(0, 200) : undefined },
      "inventory commit job enqueue failed",
    );
    throw error;
  }
}

async function raiseInventoryMismatchAlert(orderId: string, errorMessage: string): Promise<void> {
  try {
    const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, orderId));
    if (!order) return;
    const [hold] = await db
      .select()
      .from(inventoryReservationsTable)
      .where(eq(inventoryReservationsTable.orderId, orderId))
      .limit(1);
    const [line] = await db
      .select()
      .from(orderItemsTable)
      .where(eq(orderItemsTable.orderId, orderId))
      .limit(1);
    const productId = line?.productId ?? null;
    if (productId == null || !hold) {
      logger.error(
        { orderId, errorMessage, hasHold: Boolean(hold), productId },
        "inventory reconciliation required; alert skipped (missing branch product)",
      );
      return;
    }

    await db.insert(inventoryAlertsTable).values({
      branchProductId: hold.branchProductId,
      branchId: order.branchId,
      productId,
      state: "CRITICAL_STOCK",
      type: "INVENTORY_MISMATCH",
      source: "AUTOMATIC",
      status: "OPEN",
      priority: "CRITICAL",
      message: `Pago capturado sin inventario comprometido (pedido ${order.orderNumber}): ${errorMessage}`.slice(
        0,
        500,
      ),
      stock: 0,
      availableStock: 0,
      minStock: 0,
      criticalStock: null,
      channels: ["IN_APP"],
      deliveryState: "pending",
    });
  } catch (error) {
    logger.warn(
      {
        orderId,
        pgCode: pgCode(error),
        message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      },
      "inventory mismatch alert insert skipped",
    );
  }
}

export async function scheduleInventoryCommitRecovery(
  orderId: string,
  errorMessage: string,
): Promise<void> {
  await enqueueInventoryCommitJob(orderId, errorMessage);
  await raiseInventoryMismatchAlert(orderId, errorMessage);
  await writeOrderAudit({
    orderId,
    action: "PAYMENT_RECORDED",
    payload: {
      inventoryCommitPending: true,
      inventoryCommitError: errorMessage.slice(0, 200),
    },
  }).catch(() => undefined);
}

/**
 * Inventory-only recovery for orders already marked paid after a gateway capture.
 * Never contacts PayPal and never creates a new capture.
 */
export async function recoverInventoryCommitForOrder(
  orderId: string,
): Promise<{ recovered: boolean; reason: string }> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order) return { recovered: false, reason: "order_not_found" };
    if (order.paymentStatus !== "paid") return { recovered: false, reason: "not_paid" };
    if (order.inventoryCommittedAt) return { recovered: false, reason: "already_committed" };

    try {
      await commitOrderReservations(tx, order.id, null, { requireActiveHolds: true });
      await tx
        .update(ordersTable)
        .set({ inventoryCommittedAt: new Date(), updatedAt: new Date() })
        .where(eq(ordersTable.id, order.id));
      await writeOrderAudit({
        tx,
        orderId: order.id,
        action: "PAYMENT_RECORDED",
        payload: { inventoryCommitRecovered: true },
      });
      return { recovered: true, reason: "committed" };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : "commit_failed";
      await writeOrderAudit({
        tx,
        orderId: order.id,
        action: "PAYMENT_RECORDED",
        payload: { inventoryCommitRecovered: false, inventoryCommitError: message },
      });
      return { recovered: false, reason: message };
    }
  });
}

let running = false;

export async function processInventoryCommitJobs(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await ensureInventoryCommitJobsSchema();
    // Reclaim stale sending rows after process restart.
    await pool.query(
      `UPDATE inventory_commit_jobs
       SET status = 'pending', next_attempt_at = now()
       WHERE status = 'sending' AND next_attempt_at <= now()`,
    );

    for (let count = 0; count < 10; count++) {
      const { rows } = await pool.query(
        `UPDATE inventory_commit_jobs
         SET status = 'sending', next_attempt_at = now() + interval '2 minutes'
         WHERE id = (
           SELECT id FROM inventory_commit_jobs
           WHERE status IN ('pending', 'sending')
             AND next_attempt_at <= now()
             AND attempts < 12
           ORDER BY created_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         RETURNING *`,
      );
      const job = rows[0] as
        | {
            id: string;
            order_id: string;
            attempts: number;
          }
        | undefined;
      if (!job) break;

      const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, job.order_id));
      if (!order) {
        await pool.query(
          `UPDATE inventory_commit_jobs SET status = 'failed', last_error = 'ORDER_NOT_FOUND', completed_at = now() WHERE id = $1`,
          [job.id],
        );
        continue;
      }
      if (order.inventoryCommittedAt) {
        await pool.query(
          `UPDATE inventory_commit_jobs SET status = 'completed', completed_at = now(), last_error = NULL WHERE id = $1`,
          [job.id],
        );
        continue;
      }
      if (order.paymentStatus !== "paid") {
        await pool.query(
          `UPDATE inventory_commit_jobs SET status = 'failed', last_error = 'NOT_PAID', completed_at = now() WHERE id = $1`,
          [job.id],
        );
        continue;
      }

      await pool.query(
        `UPDATE inventory_commit_jobs
         SET attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now())
         WHERE id = $1`,
        [job.id],
      );

      const result = await recoverInventoryCommitForOrder(job.order_id);
      if (result.recovered) {
        await pool.query(
          `UPDATE inventory_commit_jobs SET status = 'completed', completed_at = now(), last_error = NULL WHERE id = $1`,
          [job.id],
        );
        continue;
      }

      const attempts = job.attempts + 1;
      const terminal = attempts >= 12 || result.reason === "NO_ACTIVE_HOLDS";
      await pool.query(
        `UPDATE inventory_commit_jobs
         SET status = $2, last_error = $3, next_attempt_at = now() + ($4 * interval '1 second'),
             completed_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END
         WHERE id = $1`,
        [
          job.id,
          terminal ? "failed" : "pending",
          result.reason.slice(0, 200),
          Math.min(3600, 30 * 2 ** Math.min(attempts, 8)),
        ],
      );
      if (terminal) {
        await raiseInventoryMismatchAlert(job.order_id, result.reason);
      }
    }

    // Also reclaim orphan paid orders that never got a job (e.g. crash after settle).
    const orphans = await db
      .select({ id: ordersTable.id })
      .from(ordersTable)
      .where(and(eq(ordersTable.paymentStatus, "paid"), isNull(ordersTable.inventoryCommittedAt)))
      .limit(5);
    for (const orphan of orphans) {
      await enqueueInventoryCommitJob(orphan.id, "orphan_paid_without_commit");
    }
  } catch (error) {
    logger.error({ error }, "inventory commit worker failed");
  } finally {
    running = false;
  }
}

export function startInventoryCommitWorker(intervalMs = INVENTORY_COMMIT_WORKER_INTERVAL_MS) {
  void processInventoryCommitJobs();
  const timer = setInterval(() => void processInventoryCommitJobs(), intervalMs);
  timer.unref();
  return timer;
}
