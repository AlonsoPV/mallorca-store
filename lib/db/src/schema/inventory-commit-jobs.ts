import { integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { ordersTable } from "./commerce";

export const inventoryCommitJobsTable = pgTable(
  "inventory_commit_jobs",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("inventory_commit_jobs_order_unique").on(table.orderId)],
);

export type InventoryCommitJob = typeof inventoryCommitJobsTable.$inferSelect;
