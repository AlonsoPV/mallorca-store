import { isLivePayPalUrl, isSandboxPayPalUrl } from "./payments/sandbox-lock.ts";
import { classifySale, type SaleClassification } from "./sales/confirmed-sales-core.ts";

type OrderItemRow = {
  id: number;
  productId: number | null;
  variantId: number | null;
  sku: string;
  name: string;
  variantLabel: string | null;
  quantity: number;
  listUnitPrice: number | null;
  unitPrice: number;
  lineTotal: number;
  promotionId: number | null;
  manualLineItem?: boolean | null;
  imageUrl?: string | null;
};

type OrderRow = {
  id: string;
  orderNumber: string;
  guestAccessToken: string;
  orderSource?: string | null;
  status: string;
  paymentStatus: string;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  paymentNote?: string | null;
  paymentLinkUrl?: string | null;
  amountPaid?: number | null;
  paidAt?: Date | null;
  paidByUserId?: string | null;
  inventoryCommittedAt?: Date | null;
  fulfillmentMethod: "pickup" | "delivery";
  scheduledStart: Date;
  scheduledEnd: Date;
  customerEmail: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string | null;
  deliveryAddressSnapshot?: unknown;
  customerNotes?: string | null;
  productionNotes?: string | null;
  internalNotes?: string | null;
  subtotal: number;
  promotionDiscountTotal?: number | null;
  discountAmount?: number | null;
  discountPercent?: number | null;
  discountReason?: string | null;
  couponCode?: string | null;
  couponDiscount?: number | null;
  deliveryFee: number;
  total: number;
  availabilityOverride?: boolean | null;
  overrideReason?: string | null;
  branchId: number;
  createdByUserId?: string | null;
  createdAt?: Date;
};

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function serializeOrderItems(items: Array<OrderItemRow & { imageUrl?: string | null }>) {
  return items.map((item) => ({
    id: item.id,
    productId: item.productId,
    variantId: item.variantId,
    sku: item.sku,
    name: item.name,
    variantLabel: item.variantLabel ?? null,
    quantity: item.quantity,
    listUnitPrice: item.listUnitPrice == null ? null : asNumber(item.listUnitPrice),
    unitPrice: asNumber(item.unitPrice),
    lineTotal: asNumber(item.lineTotal),
    promotionId: item.promotionId ?? null,
    manualLineItem: item.manualLineItem ?? false,
    imageUrl: item.imageUrl ?? null,
  }));
}

export function serializeAuditEvents(
  rows: Array<{
    id: number;
    action: string;
    reason: string | null;
    actorUserId: string | null;
    createdAt: Date;
    payload: string | null;
    actorName?: string | null;
  }>,
) {
  return rows.map((row) => {
    let payload: Record<string, unknown> | null = null;
    if (row.payload) {
      try {
        payload = JSON.parse(row.payload) as Record<string, unknown>;
      } catch {
        payload = null;
      }
    }
    return {
      id: row.id,
      action: row.action,
      reason: row.reason,
      actorUserId: row.actorUserId,
      actorName: row.actorName ?? null,
      createdAt: row.createdAt,
      payload,
    };
  });
}

export function serializeAdminOrder(
  order: OrderRow,
  items: Array<OrderItemRow & { imageUrl?: string | null }>,
  branchName?: string | null,
  audit: ReturnType<typeof serializeAuditEvents> = [],
  payment?: {
    providerCheckoutId?: string | null;
    providerPaymentId?: string | null;
    environment?: string | null;
    paidAt?: Date | null;
    grossAmount?: number | null;
    paypalFee?: number | null;
    netAmount?: number | null;
    feeCurrency?: string | null;
    receivableSyncedAt?: Date | null;
    receivableSource?: "settle" | "admin_sync" | null;
    platformFees?: Array<{ amount: number; currency: string | null }> | null;
  } | null,
) {
  const snapshot = order.deliveryAddressSnapshot;
  const paymentLinkIsSandbox = isSandboxPayPalUrl(order.paymentLinkUrl);
  const paymentEnvironment: "sandbox" | "live" | null =
    payment?.environment === "sandbox" || payment?.environment === "live"
      ? payment.environment
      : paymentLinkIsSandbox
        ? "sandbox"
        : isLivePayPalUrl(order.paymentLinkUrl)
          ? "live"
          : null;
  const feePresent = payment?.paypalFee != null && Number.isFinite(Number(payment.paypalFee));
  const netPresent = payment?.netAmount != null && Number.isFinite(Number(payment.netAmount));
  const captureCompleted = order.paymentStatus === "paid";
  const sale = classifySale({
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    paymentLinkUrl: order.paymentLinkUrl,
    amountPaid: order.amountPaid,
    total: order.total,
    paidAt: order.paidAt,
    status: order.status,
    paymentEnvironment,
    providerPaymentId: payment?.providerPaymentId ?? order.paymentReference,
    providerCheckoutId: payment?.providerCheckoutId,
    paymentPaidAt: payment?.paidAt ?? order.paidAt,
    netAmount: payment?.netAmount,
    paypalFee: payment?.paypalFee,
  });
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    guestAccessToken: order.guestAccessToken,
    orderSource: order.orderSource ?? "STOREFRONT",
    status: order.status,
    paymentStatus: order.paymentStatus,
    saleClassification: sale.classification as SaleClassification,
    saleClassificationLabel: sale.label,
    isConfirmedSale: sale.isConfirmedSale,
    paymentMethod: order.paymentMethod ?? null,
    paymentReference: order.paymentReference ?? payment?.providerPaymentId ?? null,
    providerCheckoutId: payment?.providerCheckoutId ?? null,
    providerPaymentId: payment?.providerPaymentId ?? order.paymentReference ?? null,
    paymentNote: order.paymentNote ?? null,
    paymentLinkUrl: order.paymentLinkUrl ?? null,
    paymentEnvironment,
    paymentLinkIsSandbox,
    amountPaid: asNumber(order.amountPaid, 0),
    paidAt: order.paidAt ?? null,
    paidByUserId: order.paidByUserId ?? null,
    paymentGrossAmount: payment?.grossAmount == null ? null : asNumber(payment.grossAmount),
    paymentPaypalFee: feePresent ? asNumber(payment!.paypalFee) : null,
    paymentNetAmount: captureCompleted && netPresent ? asNumber(payment!.netAmount) : null,
    paymentFeeCurrency: payment?.feeCurrency ?? null,
    paymentFeePending: captureCompleted ? !feePresent : true,
    paymentNetAvailable: captureCompleted && netPresent,
    paymentReceivableSyncedAt: payment?.receivableSyncedAt ?? null,
    paymentReceivableSource: payment?.receivableSource ?? null,
    paymentPlatformFees: payment?.platformFees ?? [],
    inventoryCommittedAt: order.inventoryCommittedAt ?? null,
    inventoryReconciliationRequired:
      order.paymentStatus === "paid" && !order.inventoryCommittedAt,
    fulfillmentMethod: order.fulfillmentMethod,
    scheduledStart: order.scheduledStart,
    scheduledEnd: order.scheduledEnd,
    customerEmail: order.customerEmail,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress ?? null,
    deliveryAddressSnapshot: snapshot && typeof snapshot === "object" ? snapshot : undefined,
    customerNotes: order.customerNotes ?? null,
    productionNotes: order.productionNotes ?? null,
    internalNotes: order.internalNotes ?? null,
    subtotal: asNumber(order.subtotal),
    promotionDiscountTotal: asNumber(order.promotionDiscountTotal, 0),
    discountAmount: asNumber(order.discountAmount, 0),
    discountPercent: order.discountPercent == null ? null : asNumber(order.discountPercent),
    discountReason: order.discountReason ?? null,
    couponCode: order.couponCode ?? null,
    couponDiscount: asNumber(order.couponDiscount, 0),
    deliveryFee: asNumber(order.deliveryFee, 0),
    total: asNumber(order.total),
    availabilityOverride: order.availabilityOverride ?? false,
    overrideReason: order.overrideReason ?? null,
    branchId: order.branchId,
    branchName: branchName ?? undefined,
    createdByUserId: order.createdByUserId ?? null,
    createdAt: order.createdAt,
    items: serializeOrderItems(items),
    audit,
  };
}

export function serializeStorefrontOrderDetails(
  order: OrderRow,
  items: Array<OrderItemRow & { imageUrl?: string | null }>,
  branchName?: string | null,
  payment?: {
    providerCheckoutId?: string | null;
    providerPaymentId?: string | null;
    environment?: string | null;
  } | null,
) {
  const full = serializeAdminOrder(order, items, branchName, [], payment);
  // Public/guest responses must not leak staff-only fields or capability secrets.
  const {
    guestAccessToken: _guestAccessToken,
    productionNotes: _productionNotes,
    internalNotes: _internalNotes,
    paymentNote: _paymentNote,
    paidByUserId: _paidByUserId,
    createdByUserId: _createdByUserId,
    availabilityOverride: _availabilityOverride,
    overrideReason: _overrideReason,
    inventoryReconciliationRequired: _inventoryReconciliationRequired,
    paymentGrossAmount: _paymentGrossAmount,
    paymentPaypalFee: _paymentPaypalFee,
    paymentNetAmount: _paymentNetAmount,
    paymentFeeCurrency: _paymentFeeCurrency,
    paymentFeePending: _paymentFeePending,
    paymentNetAvailable: _paymentNetAvailable,
    paymentReceivableSyncedAt: _paymentReceivableSyncedAt,
    paymentReceivableSource: _paymentReceivableSource,
    paymentPlatformFees: _paymentPlatformFees,
    audit: _audit,
    ...publicOrder
  } = full;
  return publicOrder;
}
