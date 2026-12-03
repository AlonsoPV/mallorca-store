import {
  boolean,
  pgTable,
  text,
  integer,
  jsonb,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { ordersTable } from "./commerce";
export const orderEmailJobsTable = pgTable(
  "order_email_jobs",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    audience: text("audience").notNull(),
    recipient: text("recipient"),
    payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
    sendPayload: jsonb("send_payload").$type<Record<string, unknown>>(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    providerId: text("provider_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("order_email_jobs_audience_unique").on(
      table.orderId,
      table.audience,
    ),
  ],
);

export const mailboxesTable = pgTable("mailboxes", {
  role: text("role").primaryKey(),
  address: text("address").notNull().default(""),
  displayName: text("display_name"),
  smtpUser: text("smtp_user"),
  passwordEncrypted: text("password_encrypted"),
  smtpHost: text("smtp_host").notNull().default("smtp.hostinger.com"),
  smtpPort: integer("smtp_port").notNull().default(465),
  smtpSecure: boolean("smtp_secure").notNull().default(true),
  enabled: boolean("enabled").notNull().default(true),
  /** Destinatario manual/general (avisos sucursal, bolsa, etc.). */
  recipientAddress: text("recipient_address"),
  /** Incluir responsable primario de sucursal en avisos. */
  includeBranchResponsible: boolean("include_branch_responsible").notNull().default(true),
  /** Incluir correo general (recipientAddress) en avisos a sucursal. */
  notifyGeneralEmail: boolean("notify_general_email").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
