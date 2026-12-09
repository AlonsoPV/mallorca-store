import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import {
  branchesTable,
  branchProductsTable,
  productsTable,
  productVariantsTable,
  categoriesTable,
  branchAssignmentRoleEnum,
} from "./ecommerce";

export const userRoleEnum = pgEnum("user_role", [
  "customer",
  "staff",
  "manager",
  "admin",
  "branch_manager",
  "operations",
  "operations_manager",
]);
export const cartStatusEnum = pgEnum("cart_status", [
  "active",
  "converted",
  "abandoned",
]);
export const fulfillmentMethodEnum = pgEnum("fulfillment_method", [
  "pickup",
  "delivery",
]);
export const orderStatusEnum = pgEnum("order_status", [
  "pending_payment",
  "confirmed",
  "paid",
  "preparing",
  "ready",
  "completed",
  "cancelled",
]);
export const paymentStatusEnum = pgEnum("payment_status", [
  "unpaid",
  "processing",
  "paid",
  "failed",
  "refunded",
  "partially_paid",
  "partially_refunded",
  "cancelled",
]);
export const orderSourceEnum = pgEnum("order_source", [
  "STOREFRONT",
  "PHONE",
  "WHATSAPP",
  "POS",
  "CORPORATE",
  "ADMIN",
  "OTHER",
]);
export const paymentMethodEnum = pgEnum("payment_method", [
  "ONLINE",
  "CASH",
  "TERMINAL",
  "TRANSFER",
  "PAYMENT_LINK",
  "PENDING",
  "COURTESY",
  "CASH_ON_PICKUP",
  "MERCADO_PAGO",
  "PAYPAL",
]);
export const reservationStatusEnum = pgEnum("reservation_status", [
  "active",
  "committed",
  "released",
]);
export const inventoryMovementEnum = pgEnum("inventory_movement", [
  "reserve",
  "release",
  "sale",
  "adjustment",
]);
export const inventoryMovementCategoryEnum = pgEnum("inventory_movement_category", [
  "reserve",
  "release",
  "sale",
  "adjustment",
  "manual",
  "import",
]);
export const inventoryAlertStateEnum = pgEnum("inventory_alert_state", [
  "NORMAL",
  "LOW_STOCK",
  "CRITICAL_STOCK",
  "OUT_OF_STOCK",
]);
export const inventoryAlertTypeEnum = pgEnum("inventory_alert_type", [
  "LOW_STOCK",
  "CRITICAL_STOCK",
  "OUT_OF_STOCK",
  "INVENTORY_REVIEW",
  "RESTOCK_REQUEST",
  "INVENTORY_MISMATCH",
  "CUSTOM",
]);
export const inventoryAlertSourceEnum = pgEnum("inventory_alert_source", [
  "AUTOMATIC",
  "MANUAL",
]);
export const inventoryAlertStatusEnum = pgEnum("inventory_alert_status", [
  "OPEN",
  "IN_PROGRESS",
  "RESOLVED",
  "DISMISSED",
]);
export const inventoryAlertPriorityEnum = pgEnum("inventory_alert_priority", [
  "LOW",
  "MEDIUM",
  "HIGH",
  "CRITICAL",
]);
export const orderAuditActionEnum = pgEnum("order_audit_action", [
  "CREATED_MANUAL",
  "CREATED_STOREFRONT",
  "MANUAL_DISCOUNT",
  "AVAILABILITY_OVERRIDE",
  "PAYMENT_RECORDED",
  "PAYMENT_GATEWAY_STARTED",
  "PAYMENT_WEBHOOK",
  "PAYMENT_LINK_CREATED",
  "CANCELLED",
  "LINES_CHANGED",
  "SCHEDULE_CHANGED",
  "DUPLICATED",
  "STATUS_CHANGED",
  "NOTE_UPDATED",
  "PAYMENT_LINK_EMAIL_SENT",
  "PAYMENT_LINK_EMAIL_FAILED",
  "PAYMENT_LINK_COPIED",
]);

export const usersTable = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    username: text("username"),
    passwordHash: text("password_hash"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    phone: text("phone"),
    role: userRoleEnum("role").notNull().default("customer"),
    stripeCustomerId: text("stripe_customer_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("users_email_unique").on(table.email),
    uniqueIndex("users_username_unique").on(table.username),
    uniqueIndex("users_stripe_customer_unique").on(table.stripeCustomerId),
  ],
);

export const passwordResetTokensTable = pgTable(
  "password_reset_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("password_reset_tokens_hash_idx").on(table.tokenHash),
    index("password_reset_tokens_user_idx").on(table.userId),
  ],
);

export const addressesTable = pgTable("addresses", {
  id: serial("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Casa"),
  recipientName: text("recipient_name").notNull(),
  phone: text("phone").notNull(),
  street: text("street").notNull(),
  exteriorNumber: text("exterior_number").notNull(),
  interiorNumber: text("interior_number"),
  neighborhood: text("neighborhood").notNull(),
  borough: text("borough").notNull(),
  postalCode: text("postal_code").notNull(),
  reference: text("reference"),
  latitude: numeric("latitude", { mode: "number" }).notNull(),
  longitude: numeric("longitude", { mode: "number" }).notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const cartsTable = pgTable("carts", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  branchId: integer("branch_id")
    .notNull()
    .references(() => branchesTable.id),
  /** Capability secret; required with cart id for guest cart access. */
  accessToken: text("access_token"),
  status: cartStatusEnum("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const cartItemsTable = pgTable(
  "cart_items",
  {
    id: serial("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => cartsTable.id, { onDelete: "cascade" }),
    productId: integer("product_id")
      .notNull()
      .references(() => productsTable.id),
    variantId: integer("variant_id").references(() => productVariantsTable.id),
    quantity: integer("quantity").notNull(),
    unitPrice: numeric("unit_price", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("cart_items_cart_product_variant_unique").on(
      table.cartId,
      table.productId,
      table.variantId,
    ),
  ],
);

export const ordersTable = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    orderNumber: text("order_number").notNull(),
    guestAccessToken: text("guest_access_token").notNull(),
    userId: text("user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branchesTable.id),
    cartId: text("cart_id").references(() => cartsTable.id),
    orderSource: orderSourceEnum("order_source").notNull().default("STOREFRONT"),
    status: orderStatusEnum("status").notNull().default("pending_payment"),
    paymentStatus: paymentStatusEnum("payment_status")
      .notNull()
      .default("unpaid"),
    paymentMethod: paymentMethodEnum("payment_method"),
    paymentReference: text("payment_reference"),
    paymentNote: text("payment_note"),
    paymentLinkUrl: text("payment_link_url"),
    amountPaid: numeric("amount_paid", { mode: "number" }).notNull().default(0),
    fulfillmentMethod: fulfillmentMethodEnum("fulfillment_method").notNull(),
    scheduledStart: timestamp("scheduled_start", { withTimezone: true }).notNull(),
    scheduledEnd: timestamp("scheduled_end", { withTimezone: true }).notNull(),
    customerEmail: text("customer_email").notNull(),
    customerName: text("customer_name").notNull(),
    customerPhone: text("customer_phone").notNull(),
    deliveryAddress: text("delivery_address"),
    deliveryAddressSnapshot: jsonb("delivery_address_snapshot").$type<{
      street?: string | null;
      externalNumber?: string | null;
      internalNumber?: string | null;
      neighborhood?: string | null;
      municipality?: string | null;
      city?: string | null;
      state?: string | null;
      postalCode?: string | null;
      references?: string | null;
    } | null>(),
    deliveryLatitude: numeric("delivery_latitude", { mode: "number" }),
    deliveryLongitude: numeric("delivery_longitude", { mode: "number" }),
    customerNotes: text("customer_notes"),
    productionNotes: text("production_notes"),
    internalNotes: text("internal_notes"),
    subtotal: numeric("subtotal", { mode: "number" }).notNull(),
    promotionDiscountTotal: numeric("promotion_discount_total", { mode: "number" })
      .notNull()
      .default(0),
    discountAmount: numeric("discount_amount", { mode: "number" }).notNull().default(0),
    discountPercent: numeric("discount_percent", { mode: "number" }),
    discountReason: text("discount_reason"),
    discountAppliedBy: text("discount_applied_by").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    couponCode: text("coupon_code"),
    couponDiscount: numeric("coupon_discount", { mode: "number" }).notNull().default(0),
    deliveryFee: numeric("delivery_fee", { mode: "number" }).notNull().default(0),
    total: numeric("total", { mode: "number" }).notNull(),
    availabilityOverride: boolean("availability_override").notNull().default(false),
    overrideReason: text("override_reason"),
    overrideByUserId: text("override_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    overrideAt: timestamp("override_at", { withTimezone: true }),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    paidByUserId: text("paid_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    inventoryCommittedAt: timestamp("inventory_committed_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("orders_order_number_unique").on(table.orderNumber),
    uniqueIndex("orders_cart_unique").on(table.cartId),
    uniqueIndex("orders_payment_intent_unique").on(table.stripePaymentIntentId),
  ],
);

export const orderItemsTable = pgTable("order_items", {
  id: serial("id").primaryKey(),
  orderId: text("order_id")
    .notNull()
    .references(() => ordersTable.id, { onDelete: "cascade" }),
  productId: integer("product_id").references(() => productsTable.id),
  variantId: integer("variant_id").references(() => productVariantsTable.id),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  variantLabel: text("variant_label"),
  quantity: integer("quantity").notNull(),
  listUnitPrice: numeric("list_unit_price", { mode: "number" }),
  unitPrice: numeric("unit_price", { mode: "number" }).notNull(),
  lineTotal: numeric("line_total", { mode: "number" }).notNull(),
  promotionId: integer("promotion_id"),
  manualLineItem: boolean("manual_line_item").notNull().default(false),
});

export const orderAuditLogsTable = pgTable("order_audit_logs", {
  id: serial("id").primaryKey(),
  orderId: text("order_id")
    .notNull()
    .references(() => ordersTable.id, { onDelete: "cascade" }),
  actorUserId: text("actor_user_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  action: orderAuditActionEnum("action").notNull(),
  reason: text("reason"),
  payload: text("payload"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const couponsTable = pgTable(
  "coupons",
  {
    id: serial("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(), // percentage | amount
    value: numeric("value", { mode: "number" }).notNull(),
    active: boolean("active").notNull().default(true),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    maxRedemptions: integer("max_redemptions"),
    redemptionCount: integer("redemption_count").notNull().default(0),
    minSubtotal: numeric("min_subtotal", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("coupons_code_unique").on(table.code)],
);

export const inventoryReservationsTable = pgTable("inventory_reservations", {
  id: serial("id").primaryKey(),
  orderId: text("order_id")
    .notNull()
    .references(() => ordersTable.id, { onDelete: "cascade" }),
  branchProductId: integer("branch_product_id")
    .notNull()
    .references(() => branchProductsTable.id),
  quantity: integer("quantity").notNull(),
  status: reservationStatusEnum("status").notNull().default("active"),
  consumedPhysical: boolean("consumed_physical").notNull().default(true),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const inventoryLedgerTable = pgTable("inventory_ledger", {
  id: serial("id").primaryKey(),
  branchProductId: integer("branch_product_id")
    .notNull()
    .references(() => branchProductsTable.id),
  orderId: text("order_id").references(() => ordersTable.id, {
    onDelete: "set null",
  }),
  movement: inventoryMovementEnum("movement").notNull(),
  quantityDelta: integer("quantity_delta").notNull(),
  balanceAfter: integer("balance_after").notNull(),
  previousBalance: integer("previous_balance"),
  newBalance: integer("new_balance"),
  actorUserId: text("actor_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  reference: text("reference"),
  category: inventoryMovementCategoryEnum("category").notNull().default("adjustment"),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const branchUserAssignmentsTable = pgTable(
  "branch_user_assignments",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id").notNull().references(() => branchesTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
    role: branchAssignmentRoleEnum("role").notNull().default("staff"),
    isPrimary: boolean("is_primary").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("branch_user_assignment_unique").on(table.branchId, table.userId)],
);

/** A category-level escalation contact, scoped to a branch. */
export const categoryResponsibleAssignmentsTable = pgTable(
  "category_responsible_assignments",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id").notNull().references(() => branchesTable.id, { onDelete: "cascade" }),
    categoryId: integer("category_id").notNull().references(() => categoriesTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("category_responsible_assignment_unique").on(table.branchId, table.categoryId),
  ],
);

export const inventoryAlertsTable = pgTable(
  "inventory_alerts",
  {
    id: serial("id").primaryKey(),
    branchProductId: integer("branch_product_id")
      .notNull()
      .references(() => branchProductsTable.id, { onDelete: "cascade" }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branchesTable.id, { onDelete: "cascade" }),
    productId: integer("product_id")
      .notNull()
      .references(() => productsTable.id, { onDelete: "cascade" }),
    state: inventoryAlertStateEnum("state").notNull(),
    type: inventoryAlertTypeEnum("type").notNull(),
    source: inventoryAlertSourceEnum("source").notNull().default("AUTOMATIC"),
    status: inventoryAlertStatusEnum("status").notNull().default("OPEN"),
    priority: inventoryAlertPriorityEnum("priority").notNull().default("MEDIUM"),
    message: text("message"),
    stock: integer("stock").notNull().default(0),
    availableStock: integer("available_stock"),
    minStock: integer("min_stock").notNull().default(0),
    criticalStock: integer("critical_stock"),
    responsibleName: text("responsible_name"),
    responsibleEmail: text("responsible_email"),
    responsibleUserId: text("responsible_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    deliveryState: text("delivery_state").notNull().default("pending"),
    channels: text("channels").array().notNull().default([]),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByUserId: text("resolved_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    resolutionNote: text("resolution_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("inventory_alerts_open_auto_unique")
      .on(table.productId, table.branchId, table.type)
      .where(sql`${table.status} = 'OPEN' AND ${table.source} = 'AUTOMATIC'`),
  ],
);

export const inventoryAlertEventsTable = pgTable("inventory_alert_events", {
  id: serial("id").primaryKey(),
  alertId: integer("alert_id")
    .notNull()
    .references(() => inventoryAlertsTable.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  userId: text("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const internalNotificationsTable = pgTable("internal_notifications", {
  id: serial("id").primaryKey(),
  userId: text("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  branchId: integer("branch_id").references(() => branchesTable.id, { onDelete: "cascade" }),
  alertId: integer("alert_id").references(() => inventoryAlertsTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  message: text("message").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orderPaymentsTable = pgTable(
  "order_payments",
  {
    id: serial("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    method: paymentMethodEnum("method").notNull(),
    provider: text("provider").notNull(),
    amount: numeric("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("MXN"),
    status: paymentStatusEnum("status").notNull().default("unpaid"),
    providerPaymentId: text("provider_payment_id"),
    providerCheckoutId: text("provider_checkout_id"),
    environment: text("environment").$type<"sandbox" | "live">(),
    recordedByUserId: text("recorded_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** PayPal seller_receivable_breakdown.gross_amount (never invent). */
    grossAmount: numeric("gross_amount", { mode: "number" }),
    /** PayPal seller_receivable_breakdown.paypal_fee. */
    paypalFee: numeric("paypal_fee", { mode: "number" }),
    /** PayPal seller_receivable_breakdown.net_amount. */
    netAmount: numeric("net_amount", { mode: "number" }),
    feeCurrency: text("fee_currency"),
    receivableBreakdown: jsonb("receivable_breakdown").$type<Record<string, unknown>>(),
    receivableSyncedAt: timestamp("receivable_synced_at", { withTimezone: true }),
    receivableSource: text("receivable_source").$type<"settle" | "admin_sync">(),
  },
  (table) => [
    check(
      "order_payments_environment_check",
      sql`${table.environment} IS NULL OR ${table.environment} IN ('sandbox', 'live')`,
    ),
    check(
      "order_payments_receivable_source_check",
      sql`${table.receivableSource} IS NULL OR ${table.receivableSource} IN ('settle', 'admin_sync')`,
    ),
  ],
);

export const paymentMethodConfigsTable = pgTable("payment_method_configs", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  provider: text("provider").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  allowPickup: boolean("allow_pickup").notNull().default(true),
  allowDelivery: boolean("allow_delivery").notNull().default(false),
  configurationStatus: text("configuration_status").notNull().default("not_configured"),
  customerLabel: text("customer_label").notNull(),
  customerDescription: text("customer_description"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const branchPaymentMethodsTable = pgTable(
  "branch_payment_methods",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branchesTable.id, { onDelete: "cascade" }),
    methodCode: text("method_code")
      .notNull()
      .references(() => paymentMethodConfigsTable.code, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
  },
  (table) => [uniqueIndex("branch_payment_methods_unique").on(table.branchId, table.methodCode)],
);

export const paymentProviderSettingsTable = pgTable("payment_provider_settings", {
  provider: text("provider").primaryKey(),
  sandbox: boolean("sandbox").notNull().default(true),
  publicKey: text("public_key"),
  accessTokenEncrypted: text("access_token_encrypted"),
  webhookSecretEncrypted: text("webhook_secret_encrypted"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const paymentLinkTokensTable = pgTable(
  "payment_link_tokens",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    tokenCiphertext: text("token_ciphertext"),
    amount: numeric("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("MXN"),
    provider: text("provider").notNull().default("PAYPAL"),
    createdByUserId: text("created_by_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    recipientEmail: text("recipient_email"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("payment_link_tokens_hash_idx").on(table.tokenHash),
    index("payment_link_tokens_order_idx").on(table.orderId),
  ],
);

export const paymentLinkNotificationsTable = pgTable(
  "payment_link_notifications",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    recipient: text("recipient"),
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    actorUserId: text("actor_user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    templateId: text("template_id").notNull().default("payment_link_invite"),
    templateVersion: text("template_version").notNull().default("1"),
    tokenId: bigint("token_id", { mode: "number" }).references(() => paymentLinkTokensTable.id, {
      onDelete: "set null",
    }),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("payment_link_notifications_order_idx").on(table.orderId)],
);

export const paymentNotificationSettingsTable = pgTable("payment_notification_settings", {
  id: integer("id").primaryKey().default(1),
  autoInviteEnabled: boolean("auto_invite_enabled").notNull().default(false),
  autoInviteDelaySeconds: integer("auto_invite_delay_seconds").notNull().default(120),
  updatedByUserId: text("updated_by_user_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const paymentLinkInviteJobsTable = pgTable(
  "payment_link_invite_jobs",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => ordersTable.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("payment_link_invite_jobs_order_unique").on(table.orderId)],
);

export const paymentEventsTable = pgTable(
  "payment_events",
  {
    id: serial("id").primaryKey(),
    provider: text("provider").notNull(),
    eventKey: text("event_key").notNull(),
    orderId: text("order_id").references(() => ordersTable.id, { onDelete: "set null" }),
    outcome: text("outcome").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("payment_events_provider_event_key").on(table.provider, table.eventKey)],
);

export const insertUserSchema = createInsertSchema(usersTable).omit({
  createdAt: true,
  updatedAt: true,
});
export const insertAddressSchema = createInsertSchema(addressesTable).omit({
  id: true,
  createdAt: true,
});
export const insertCartSchema = createInsertSchema(cartsTable).omit({
  createdAt: true,
  updatedAt: true,
});

export type User = typeof usersTable.$inferSelect;
export type Address = typeof addressesTable.$inferSelect;
export type Cart = typeof cartsTable.$inferSelect;
export type CartItem = typeof cartItemsTable.$inferSelect;
export type Order = typeof ordersTable.$inferSelect;
export type OrderItem = typeof orderItemsTable.$inferSelect;
export type OrderAuditLog = typeof orderAuditLogsTable.$inferSelect;
export type Coupon = typeof couponsTable.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type InsertAddress = z.infer<typeof insertAddressSchema>;
export type InsertCart = z.infer<typeof insertCartSchema>;
export type BranchUserAssignment = typeof branchUserAssignmentsTable.$inferSelect;
export type CategoryResponsibleAssignment = typeof categoryResponsibleAssignmentsTable.$inferSelect;
export type InventoryAlert = typeof inventoryAlertsTable.$inferSelect;
export type InternalNotification = typeof internalNotificationsTable.$inferSelect;
export type OrderPayment = typeof orderPaymentsTable.$inferSelect;
export type PaymentMethodConfig = typeof paymentMethodConfigsTable.$inferSelect;
export type BranchPaymentMethod = typeof branchPaymentMethodsTable.$inferSelect;
export type PaymentProviderSettings = typeof paymentProviderSettingsTable.$inferSelect;
export type PaymentEvent = typeof paymentEventsTable.$inferSelect;
export type PaymentLinkToken = typeof paymentLinkTokensTable.$inferSelect;
export type PaymentLinkNotification = typeof paymentLinkNotificationsTable.$inferSelect;
export type PaymentNotificationSettings = typeof paymentNotificationSettingsTable.$inferSelect;
export type PaymentLinkInviteJob = typeof paymentLinkInviteJobsTable.$inferSelect;