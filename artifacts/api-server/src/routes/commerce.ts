import { buildReceiptPdf, receiptFilename } from "../../order-receipt.mjs";
import { receiptSnapshot } from "../../../../lib/purchase-result.mjs";
import { orderEmailStatus, processOrderEmails } from "../lib/order-emails";
import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, sql, desc } from "drizzle-orm";
import {
  db, branchesTable, cartsTable, cartItemsTable, productsTable,
  productVariantsTable, branchProductsTable, ordersTable, orderPaymentsTable, usersTable,
} from "@workspace/db";
import {
  CreateCartSessionBody, CreateCartSessionResponse, GetCartParams, GetCartResponse,
  AddCartItemParams, AddCartItemBody, AddCartItemResponse, UpdateCartItemParams,
  UpdateCartItemBody, UpdateCartItemResponse, DeleteCartItemParams, DeleteCartItemResponse,
  ValidateDeliveryBody, ValidateDeliveryResponse, ListFulfillmentSlotsQueryParams,
  ListFulfillmentSlotsResponse, CreateOrderBody, CreateOrderResponse, StartOrderPaymentBody,
  StartOrderPaymentResponse,
  PreviewFulfillmentBody, PreviewFulfillmentResponse,
  PreviewCartBranchParams, PreviewCartBranchBody, PreviewCartBranchResponse,
  GetOrderDetailsParams, GetOrderDetailsResponse, GetGuestOrderDetailsParams,
  GetGuestOrderDetailsResponse, GetMeResponse, UpdateMeBody, UpdateMeResponse,
  ListMyOrdersResponse, ListCheckoutPaymentMethodsQueryParams, ListCheckoutPaymentMethodsResponse,
  RequestPasswordResetBody, ConfirmPasswordResetBody,
  ResolveStaffUsernameBody, ResolveStaffUsernameResponse,
  type Cart as CartShape,
} from "@workspace/api-zod";
import {
  calculatePromotionPrice,
  getActivePromotion,
  resolveCatalogPrice,
  serializeBranch,
} from "../lib/catalog";
import { buildBranchPreviewItems } from "../lib/branch-preview";
import { getRequestUser, requireAuth } from "../middlewares/auth";
import { rateLimit } from "../lib/rate-limit";
import { publicValidationError } from "../lib/public-validation-error";
import { secretsMatch } from "../lib/secure-compare";
import { findUserByIdentifier } from "../lib/admin-users";
import { verifyPassword } from "../lib/password";
import { confirmPasswordReset, requestPasswordReset } from "../lib/password-reset";
import { resolveStaffUsername } from "../lib/staff-username-resolution";
import crypto from "node:crypto";
import { applyInventoryAlert } from "../lib/inventory-alerts";
import { validateDeliveryCoverage } from "../lib/delivery-validation";
import {
  cartLeadMinutes,
  fulfillmentSchedule,
  isReadyForLead,
  isValidSlotTime,
  itemLeadMinutes,
  leadRequirementReason,
  mexicoDate,
  reservationTtlMinutesUntil,
} from "../lib/fulfillment-schedule";
import {
  createOrder,
  findOrderWithItems,
  OrderCreateError,
  releaseExpiredReservations,
  type CreateOrderResult,
} from "../lib/order-create";
import { serializeStorefrontOrderDetails } from "../lib/order-serialize";
import { logger } from "../lib/logger";
import { isMissingCartAccessTokenError, pgCode } from "../lib/pg-code";
import { ensureCriticalSchema } from "../lib/ensure-critical-schema";
import { loadReservedByBranchProductIds, sellableUnits } from "../lib/reserved-stock";
import {
  applyGatewayWebhook,
  gatewayCodeFromPath,
  loadExecutableGatewayCredentials,
  PaymentGatewayError,
  reconcileGatewayPayment,
  resolveAvailableMethods,
  resolveConfiguredPublicOrigin,
  startGatewayCheckout,
  inspectPublicPaymentLink,
  startPaymentLinkCheckout,
  syncPaymentLink,
  type GatewayCredentials,
  type StorefrontPaymentMethod,
} from "../lib/payments";

const router: IRouter = Router();
const id = () => crypto.randomUUID();
const newCartAccessToken = () => crypto.randomBytes(24).toString("hex");

/** Converted/abandoned carts must look gone so older storefronts recover via "Cart not found". */
function sendCartGone(
  res: { status(code: number): { json(body: unknown): unknown } },
  code: "CART_NOT_FOUND" | "CART_ALREADY_CONVERTED",
) {
  res.status(404).json({ error: "Cart not found", code });
}

function readCartAccessToken(req: Request): string | undefined {
  const header = req.get("x-cart-token")?.trim();
  if (header) return header;
  const bodyToken =
    req.body && typeof req.body === "object" && typeof (req.body as { accessToken?: unknown }).accessToken === "string"
      ? String((req.body as { accessToken: string }).accessToken).trim()
      : "";
  return bodyToken || undefined;
}

async function loadCartRow(cartId: string) {
  const read = async () => {
    const [cart] = await db.select().from(cartsTable).where(eq(cartsTable.id, cartId)).limit(1);
    return cart;
  };
  try {
    return await read();
  } catch (error) {
    if (!isMissingCartAccessTokenError(error)) throw error;
    await ensureCriticalSchema();
    return await read();
  }
}

async function requireCartAccess(
  req: Request,
  res: Response,
  cartId: string,
): Promise<{ id: string; branchId: number; status: string; accessToken: string | null } | null> {
  const cart = await loadCartRow(cartId);
  if (!cart) {
    sendCartGone(res, "CART_NOT_FOUND");
    return null;
  }
  if (cart.status !== "active") {
    sendCartGone(res, "CART_ALREADY_CONVERTED");
    return null;
  }
  const presented = readCartAccessToken(req);
  if (!cart.accessToken) {
    const token = newCartAccessToken();
    await db
      .update(cartsTable)
      .set({ accessToken: token, updatedAt: new Date() })
      .where(eq(cartsTable.id, cart.id));
    cart.accessToken = token;
  }
  if (!secretsMatch(cart.accessToken, presented)) {
    res.status(404).json({ error: "Cart not found", code: "CART_NOT_FOUND" });
    return null;
  }
  return cart;
}

export { applyInventoryAlert };

async function cartView(cartId: string): Promise<CartShape | undefined> {
  const [row] = await db.select({ cart: cartsTable, branch: branchesTable }).from(cartsTable)
    .innerJoin(branchesTable, eq(cartsTable.branchId, branchesTable.id)).where(eq(cartsTable.id, cartId));
  if (!row) return undefined;
  const items = await db.select({ item: cartItemsTable, product: productsTable, variant: productVariantsTable, branchProduct: branchProductsTable })
    .from(cartItemsTable).innerJoin(productsTable, eq(cartItemsTable.productId, productsTable.id))
    .leftJoin(productVariantsTable, eq(cartItemsTable.variantId, productVariantsTable.id))
    .leftJoin(branchProductsTable, and(
      eq(branchProductsTable.productId, cartItemsTable.productId),
      eq(branchProductsTable.branchId, row.cart.branchId),
    ))
    .where(eq(cartItemsTable.cartId, cartId));
  const lines = await Promise.all(items.map(async ({ item, product, variant, branchProduct }) => {
    const basePrice = variant?.price ?? branchProduct?.priceOverride ?? product.price;
    const legacySalePrice =
      variant?.salePrice ??
      branchProduct?.salePriceOverride ??
      product.salePrice;
    const promotion = branchProduct
      ? await getActivePromotion(product.id, row.cart.branchId)
      : undefined;
    const resolved = resolveCatalogPrice(
      basePrice,
      legacySalePrice,
      promotion?.promotion,
    );
    const unitPrice = resolved.finalPrice;
    return {
      id: item.id, productId: item.productId, variantId: item.variantId, sku: variant?.sku ?? product.sku,
      name: product.name, variantLabel: variant ? `${variant.name}: ${variant.value}` : null,
      quantity: item.quantity, unitPrice, listUnitPrice: basePrice, lineTotal: unitPrice * item.quantity,
      imageUrl: product.imageUrl ?? null,
      promotionId: promotion?.promotion.id ?? null,
      promotionName: promotion?.promotion.name ?? null,
      savings: resolved.savings * item.quantity,
    };
  }));
  return { id: cartId, branch: serializeBranch(row.branch), items: lines, subtotal: lines.reduce((s, x) => s + x.lineTotal, 0),
    quantity: lines.reduce((s, x) => s + x.quantity, 0),
    maxLeadTimeMinutes: cartLeadMinutes(
      items.map(({ product, branchProduct }) => ({
        minimumLeadTimeHours: product.minimumLeadTimeHours,
        itemPreparationTimeMinutes: branchProduct?.preparationTimeMinutes,
      })),
      row.branch.preparationTimeMinutes,
    ),
  };
}

router.post("/cart/session", async (req, res): Promise<void> => {
  await ensureCriticalSchema();
  await releaseExpiredReservations();
  const parsed = CreateCartSessionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: publicValidationError("Datos de carrito inválidos", parsed.error.message) });
    return;
  }
  const user = await getRequestUser(req);
  const presentedToken = readCartAccessToken(req);
  let cart = parsed.data.cartId
    ? await loadCartRow(parsed.data.cartId)
    : undefined;
  if (cart && cart.branchId !== parsed.data.branchId) {
    res.status(409).json({ error: "Cart branch mismatch" });
    return;
  }
  if (cart && cart.status !== "active") cart = undefined;
  if (cart?.accessToken && !secretsMatch(cart.accessToken, presentedToken)) {
    // Stolen/guessed cart id without secret → start a fresh cart for this branch.
    cart = undefined;
  }
  if (!cart) {
    const accessToken = newCartAccessToken();
    [cart] = await db
      .insert(cartsTable)
      .values({
        id: id(),
        branchId: parsed.data.branchId,
        userId: user?.id,
        accessToken,
      })
      .returning();
  } else if (!cart.accessToken) {
    const accessToken = newCartAccessToken();
    const [updated] = await db
      .update(cartsTable)
      .set({ accessToken, updatedAt: new Date() })
      .where(eq(cartsTable.id, cart.id))
      .returning();
    cart = updated ?? { ...cart, accessToken };
  }
  const view = await cartView(cart.id);
  const parsedView = CreateCartSessionResponse.parse(view);
  res.json({ ...parsedView, accessToken: cart.accessToken });
});

router.get("/cart/:id", async (req, res): Promise<void> => {
  await ensureCriticalSchema();
  const p = GetCartParams.safeParse(req.params);
  if (!p.success) {
    res.status(400).json({ error: publicValidationError("Carrito inválido", p.error.message) });
    return;
  }
  const cart = await requireCartAccess(req, res, p.data.id);
  if (!cart) return;
  const view = await cartView(cart.id);
  if (!view) {
    res.status(404).json({ error: "Cart not found" });
    return;
  }
  res.json(GetCartResponse.parse(view));
});

router.post("/cart/:id/branch-preview", async (req, res): Promise<void> => {
  const p = PreviewCartBranchParams.safeParse(req.params);
  const b = PreviewCartBranchBody.safeParse(req.body);
  if (!p.success || !b.success) { res.status(400).json({ error: "Invalid branch preview" }); return; }

  const [targetBranch] = await db.select().from(branchesTable)
    .where(and(eq(branchesTable.id, b.data.branchId), eq(branchesTable.active, true)));
  const cart = await requireCartAccess(req, res, p.data.id);
  if (!cart) return;
  if (!targetBranch) { res.status(404).json({ error: "Cart or branch not found" }); return; }

  const rows = await db.select({
    item: cartItemsTable,
    product: productsTable,
    branchProduct: branchProductsTable,
  })
    .from(cartItemsTable)
    .innerJoin(productsTable, eq(cartItemsTable.productId, productsTable.id))
    .leftJoin(
      branchProductsTable,
      and(
        eq(branchProductsTable.productId, cartItemsTable.productId),
        eq(branchProductsTable.branchId, targetBranch.id),
      ),
    )
    .where(eq(cartItemsTable.cartId, cart.id));

  const previewItems = buildBranchPreviewItems(rows);
  const reservedByBp = await loadReservedByBranchProductIds(
    rows.flatMap((row) => (row.branchProduct?.id ? [row.branchProduct.id] : [])),
  );
  const sellableItems = previewItems.map((item, index) => {
    const bp = rows[index]?.branchProduct;
    if (!bp) return item;
    const inventory = sellableUnits(bp.inventory, reservedByBp.get(bp.id) ?? 0);
    return {
      ...item,
      inventory,
      available: Boolean(bp.available && inventory >= item.quantity && rows[index]?.product.status === "active"),
    };
  });
  const items = await Promise.all(sellableItems.map(async (item) => {
    const promotion = await getActivePromotion(item.productId, b.data.branchId);
    if (!promotion) return item;
    return {
      ...item,
      salePrice: calculatePromotionPrice(item.price, promotion.promotion).finalPrice,
    };
  }));

  res.json(PreviewCartBranchResponse.parse({
    branch: serializeBranch(targetBranch),
    items,
    unavailableItems: items.filter((item) => !item.available),
  }));
});

router.post("/cart/:id/items", async (req, res): Promise<void> => {
  await releaseExpiredReservations();
  const p = AddCartItemParams.safeParse(req.params), b = AddCartItemBody.safeParse(req.body);
  if (!p.success || !b.success) { res.status(400).json({ error: "Invalid cart item" }); return; }
  const accessed = await requireCartAccess(req, res, p.data.id);
  if (!accessed) return;
  const [cart] = await db.select({ cart: cartsTable, branch: branchesTable }).from(cartsTable).innerJoin(branchesTable, eq(cartsTable.branchId, branchesTable.id)).where(eq(cartsTable.id, p.data.id));
  if (!cart) { sendCartGone(res, "CART_NOT_FOUND"); return; }
  const [product] = await db.select({ product: productsTable, bp: branchProductsTable }).from(branchProductsTable)
    .innerJoin(productsTable, eq(branchProductsTable.productId, productsTable.id))
    .where(and(eq(branchProductsTable.branchId, cart.cart.branchId), eq(productsTable.id, b.data.productId)));
  if (!cart.branch.active || !product?.bp.available || product.product.status !== "active") { res.status(409).json({ error: "Product unavailable" }); return; }
  const variant = b.data.variantId ? (await db.select().from(productVariantsTable).where(and(eq(productVariantsTable.id, b.data.variantId), eq(productVariantsTable.productId, b.data.productId), eq(productVariantsTable.active, true))))[0] : undefined;
  if (b.data.variantId && !variant) { res.status(409).json({ error: "Variant unavailable" }); return; }
  const basePrice = variant?.price ?? product.bp.priceOverride ?? product.product.price;
  const legacySalePrice = variant?.salePrice ?? product.bp.salePriceOverride ?? product.product.salePrice;
  const promotion = await getActivePromotion(product.product.id, cart.cart.branchId);
  const price = resolveCatalogPrice(
    basePrice,
    legacySalePrice,
    promotion?.promotion,
  ).finalPrice;
  const existing = await db.select().from(cartItemsTable).where(and(eq(cartItemsTable.cartId, cart.cart.id), eq(cartItemsTable.productId, b.data.productId), b.data.variantId == null ? sql`${cartItemsTable.variantId} is null` : eq(cartItemsTable.variantId, b.data.variantId as number)));
  const resulting = (existing[0]?.quantity ?? 0) + b.data.quantity;
  const reserved = await loadReservedByBranchProductIds([product.bp.id]);
  const sellable = sellableUnits(product.bp.inventory, reserved.get(product.bp.id) ?? 0);
  if (resulting > sellable) { res.status(409).json({ error: "Insufficient inventory" }); return; }
  if (existing[0]) await db.update(cartItemsTable).set({ quantity: resulting, unitPrice: price }).where(eq(cartItemsTable.id, existing[0].id));
  else await db.insert(cartItemsTable).values({ cartId: cart.cart.id, productId: b.data.productId, variantId: b.data.variantId ?? null, quantity: b.data.quantity, unitPrice: price });
  res.json(AddCartItemResponse.parse(await cartView(cart.cart.id)));
});

router.patch("/cart/:id/items/:itemId", async (req, res): Promise<void> => {
  await releaseExpiredReservations();
  const p = UpdateCartItemParams.safeParse(req.params), b = UpdateCartItemBody.safeParse(req.body);
  if (!p.success || !b.success) { res.status(400).json({ error: "Invalid item" }); return; }
  if (!(await requireCartAccess(req, res, p.data.id))) return;
  const [row] = await db.select({ item: cartItemsTable, bp: branchProductsTable }).from(cartItemsTable)
    .innerJoin(cartsTable, eq(cartItemsTable.cartId, cartsTable.id))
    .innerJoin(branchProductsTable, and(eq(branchProductsTable.branchId, cartsTable.branchId), eq(branchProductsTable.productId, cartItemsTable.productId)))
    .where(and(eq(cartItemsTable.id, p.data.itemId), eq(cartItemsTable.cartId, p.data.id)));
  if (!row) { res.status(409).json({ error: "Insufficient inventory or item not found" }); return; }
  const reserved = await loadReservedByBranchProductIds([row.bp.id]);
  const sellable = sellableUnits(row.bp.inventory, reserved.get(row.bp.id) ?? 0);
  if (b.data.quantity > sellable) { res.status(409).json({ error: "Insufficient inventory or item not found" }); return; }
  await db.update(cartItemsTable).set({ quantity: b.data.quantity }).where(eq(cartItemsTable.id, p.data.itemId));
  res.json(UpdateCartItemResponse.parse(await cartView(p.data.id)));
});
router.delete("/cart/:id/items/:itemId", async (req, res): Promise<void> => {
  const p = DeleteCartItemParams.safeParse(req.params);
  if (!p.success) {
    res.status(400).json({ error: publicValidationError("Ítem inválido", p.error.message) });
    return;
  }
  if (!(await requireCartAccess(req, res, p.data.id))) return;
  await db.delete(cartItemsTable).where(and(eq(cartItemsTable.id, p.data.itemId), eq(cartItemsTable.cartId, p.data.id)));
  res.json(DeleteCartItemResponse.parse(await cartView(p.data.id)));
});

router.post("/fulfillment/delivery-validation", async (req, res): Promise<void> => {
  const p = ValidateDeliveryBody.safeParse(req.body);
  if (!p.success) {
    res.status(400).json({ error: publicValidationError("Datos de entrega inválidos", p.error.message) });
    return;
  }
  const [b] = await db.select().from(branchesTable).where(eq(branchesTable.id, p.data.branchId));
  const result = validateDeliveryCoverage({
    branch: b,
    latitude: p.data.latitude,
    longitude: p.data.longitude,
    subtotal: p.data.subtotal,
  });
  res.json(ValidateDeliveryResponse.parse(result));
});

router.get("/fulfillment/slots", async (req, res): Promise<void> => {
  await releaseExpiredReservations();
  const p = ListFulfillmentSlotsQueryParams.safeParse(req.query);
  if (!p.success) {
    res.status(400).json({ error: publicValidationError("Parámetros de horario inválidos", p.error.message) });
    return;
  }
  const [b] = await db.select().from(branchesTable).where(eq(branchesTable.id, p.data.branchId)); if (!b) { res.status(404).json({ error: "Branch not found" }); return; }
  if ((p.data.method === "pickup" && !b.pickupAvailable) || (p.data.method === "delivery" && !b.deliveryAvailable)) { res.json([]); return; }
  let cart: Awaited<ReturnType<typeof cartView>> | undefined;
  if (p.data.cartId) {
    const owned = await requireCartAccess(req, res, p.data.cartId);
    if (!owned) return;
    cart = await cartView(owned.id);
  }
  if (cart && cart.branch.id !== b.id) { res.status(409).json({ error: "Cart branch mismatch" }); return; }
  const schedule = fulfillmentSchedule(b, p.data.date, p.data.method, cart?.maxLeadTimeMinutes ?? 0);
  if (!schedule) { res.json([]); return; }
  const slots = []; for (let t = schedule.first; t + schedule.intervalMs <= schedule.close; t += schedule.intervalMs) {
    const s = new Date(t), e = new Date(t + schedule.intervalMs);
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(ordersTable).where(and(
      eq(ordersTable.branchId, b.id),
      eq(ordersTable.scheduledStart, s),
      eq(ordersTable.fulfillmentMethod, p.data.method),
      sql`${ordersTable.status} <> 'cancelled'`,
    ));
    slots.push({ start: s, end: e, available: count < schedule.capacity, remainingCapacity: Math.max(0, schedule.capacity - count) });
  } res.json(ListFulfillmentSlotsResponse.parse(slots));
});

router.post("/fulfillment/preview", async (req, res): Promise<void> => {
  await releaseExpiredReservations();
  const body = PreviewFulfillmentBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: publicValidationError("Datos de fulfillment inválidos", body.error.message) });
    return;
  }

  const owned = await requireCartAccess(req, res, body.data.cartId);
  if (!owned) return;
  const cart = await cartView(owned.id);
  if (!cart || !cart.items.length) { res.status(409).json({ error: "Cart is empty" }); return; }

  const [branch] = await db.select().from(branchesTable).where(eq(branchesTable.id, cart.branch.id));
  if (!branch) { res.status(404).json({ error: "Branch not found" }); return; }

  const scheduled = new Date(body.data.scheduledStart);
  const schedule = Number.isFinite(scheduled.getTime())
    ? fulfillmentSchedule(branch, mexicoDate(scheduled), body.data.fulfillmentMethod, cart.maxLeadTimeMinutes)
    : undefined;
  const slotWindowValid = Boolean(schedule && isValidSlotTime(schedule, scheduled));
  const methodAvailable = body.data.fulfillmentMethod === "pickup"
    ? branch.pickupAvailable
    : branch.deliveryAvailable;
  const [{ count: booked }] = await db.select({ count: sql<number>`count(*)::int` })
    .from(ordersTable)
    .where(and(
      eq(ordersTable.branchId, branch.id),
      eq(ordersTable.scheduledStart, scheduled),
      eq(ordersTable.fulfillmentMethod, body.data.fulfillmentMethod),
      sql`${ordersTable.status} <> 'cancelled'`,
    ));
  const slotAvailable = Boolean(slotWindowValid && methodAvailable && schedule && booked < schedule.capacity);
  const slotReason = !methodAvailable
    ? body.data.fulfillmentMethod === "delivery"
      ? "Esta sucursal no ofrece delivery."
      : "Esta sucursal no ofrece pickup."
    : !slotWindowValid
    ? "Este horario ya no está disponible para la sucursal."
    : booked >= (schedule?.capacity ?? 0)
      ? "Este horario está lleno."
      : null;

  const rows = await db.select({ item: cartItemsTable, product: productsTable, branchProduct: branchProductsTable })
    .from(cartItemsTable)
    .innerJoin(productsTable, eq(cartItemsTable.productId, productsTable.id))
    .innerJoin(branchProductsTable, and(
      eq(branchProductsTable.productId, cartItemsTable.productId),
      eq(branchProductsTable.branchId, branch.id),
    ))
    .where(eq(cartItemsTable.cartId, cart.id));

  const reservedByBp = await loadReservedByBranchProductIds(rows.map(({ branchProduct }) => branchProduct.id));

  const items = rows.map(({ item, product, branchProduct }) => {
    const requiredLeadMinutes = itemLeadMinutes({
      minimumLeadTimeHours: product.minimumLeadTimeHours,
      itemPreparationTimeMinutes: branchProduct.preparationTimeMinutes,
      branchPreparationTimeMinutes: branch.preparationTimeMinutes,
    });
    const sellable = sellableUnits(branchProduct.inventory, reservedByBp.get(branchProduct.id) ?? 0);
    const leadReady = isReadyForLead(scheduled, requiredLeadMinutes);
    const available = Boolean(
      slotAvailable &&
      product.status === "active" &&
      branchProduct.available &&
      sellable >= item.quantity &&
      leadReady,
    );
    return {
      cartItemId: item.id,
      productId: product.id,
      name: product.name,
      quantity: item.quantity,
      available,
      reason: available
        ? null
        : !slotAvailable
          ? slotReason
          : !leadReady
          ? leadRequirementReason(requiredLeadMinutes)
            : "No disponible para esta sucursal.",
    };
  });

  res.json(PreviewFulfillmentResponse.parse({
    scheduledStart: scheduled,
    slotAvailable,
    slotReason,
    items,
    unavailableItems: items.filter((item) => !item.available),
  }));
});

function orderShape(order: NonNullable<Awaited<ReturnType<typeof findOrderWithItems>>>) {
  return order;
}

function sendOrderCreateError(res: { status(code: number): { json(body: unknown): unknown } }, error: unknown): void {
  if (error instanceof OrderCreateError) {
    res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    return;
  }
  logger.error({
    event: "order_route_failed",
    pgCode: pgCode(error),
    name: error instanceof Error ? error.name : undefined,
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }, "order route failed");
  res.status(500).json({ error: "No se pudo crear el pedido", code: "ORDER_CREATE_FAILED" });
}

function createdOrderFallback(result: CreateOrderResult) {
  const order = result.order!;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    guestAccessToken: order.guestAccessToken,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod ?? null,
    fulfillmentMethod: order.fulfillmentMethod,
    scheduledStart: order.scheduledStart,
    scheduledEnd: order.scheduledEnd,
    customerEmail: order.customerEmail,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress ?? null,
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    total: order.total,
    items: (result.items ?? []).map((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      sku: item.sku,
      name: item.name,
      variantLabel: item.variantLabel ?? null,
      quantity: item.quantity,
      listUnitPrice: item.listUnitPrice,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
      promotionId: item.promotionId,
      manualLineItem: item.manualLineItem,
    })),
  };
}

function storefrontOrderInput(
  cart: { branchId: number; id: string },
  body: {
    fulfillmentMethod: "pickup" | "delivery";
    scheduledStart: string | Date;
    customerEmail: string;
    customerName: string;
    customerPhone: string;
    notes?: string | null;
    paymentMethod?: StorefrontPaymentMethod | null;
    deliveryAddress?: string | null;
    deliveryAddressSnapshot?: {
      street?: string | null;
      externalNumber?: string | null;
      internalNumber?: string | null;
      neighborhood?: string | null;
      municipality?: string | null;
      city?: string | null;
      state?: string | null;
      postalCode?: string | null;
      references?: string | null;
    } | null;
    deliveryLatitude?: number | null;
    deliveryLongitude?: number | null;
  },
  userId?: string,
) {
  return {
    orderSource: "STOREFRONT" as const,
    branchId: cart.branchId,
    cartId: cart.id,
    userId,
    fulfillmentMethod: body.fulfillmentMethod,
    scheduledStart: body.scheduledStart,
    customerEmail: body.customerEmail,
    customerName: body.customerName,
    customerPhone: body.customerPhone,
    customerNotes: body.notes ?? null,
    deliveryAddress: body.fulfillmentMethod === "delivery" ? body.deliveryAddress ?? null : null,
    deliveryAddressSnapshot: body.fulfillmentMethod === "delivery" ? body.deliveryAddressSnapshot ?? null : null,
    deliveryLatitude: body.fulfillmentMethod === "delivery" ? body.deliveryLatitude ?? null : null,
    deliveryLongitude: body.fulfillmentMethod === "delivery" ? body.deliveryLongitude ?? null : null,
    paymentMethod: body.paymentMethod ?? (body.fulfillmentMethod === "pickup" ? "CASH_ON_PICKUP" : "PENDING"),
    markPaid: false as const,
  };
}

router.get("/checkout/payment-methods", async (req, res): Promise<void> => {
  const q = ListCheckoutPaymentMethodsQueryParams.safeParse(req.query);
  if (!q.success) {
    res.status(400).json({ error: publicValidationError("Parámetros de pago inválidos", q.error.message) });
    return;
  }
  const methods = await resolveAvailableMethods({
    branchId: q.data.branchId,
    fulfillmentMethod: q.data.fulfillmentMethod,
    audience: "storefront",
  });
  res.json(ListCheckoutPaymentMethodsResponse.parse(methods));
});

router.post("/orders/preview", async (req, res): Promise<void> => {
  const b = CreateOrderBody.safeParse(req.body);
  if (!b.success) {
    res.status(400).json({ error: publicValidationError("Datos de pedido inválidos", b.error.message) });
    return;
  }
  const requestUser = await getRequestUser(req);
  const cart = await requireCartAccess(req, res, b.data.cartId);
  if (!cart) return;
  try {
    const result = await createOrder({
      ...storefrontOrderInput(cart, b.data, requestUser?.id),
      previewOnly: true,
    });
    res.json({
      lines: result.lines,
      subtotal: result.subtotal,
      promotionDiscountTotal: result.promotionDiscountTotal,
      discountAmount: result.discountAmount,
      discountPercent: result.discountPercent,
      couponCode: result.couponCode,
      couponDiscount: result.couponDiscount,
      deliveryFee: result.deliveryFee,
      total: result.total,
      errors: result.errors,
    });
  } catch (error) {
    sendOrderCreateError(res, error);
  }
});

router.post(
  "/orders",
  rateLimit({ name: "storefront-orders", windowMs: 60_000, max: 20 }),
  async (req, res): Promise<void> => {
  const b = CreateOrderBody.safeParse(req.body);
  if (!b.success) { res.status(400).json({ error: "Datos de pedido inválidos" }); return; }
  const requestUser = await getRequestUser(req);
  const cart = await requireCartAccess(req, res, b.data.cartId);
  if (!cart) return;
  try {
    const result = await createOrder(storefrontOrderInput(cart, b.data, requestUser?.id));
    if (!result.order) { res.status(500).json({ error: "No se pudo crear el pedido", code: "ORDER_CREATE_FAILED" }); return; }
    try {
      const full = await findOrderWithItems(result.order.id);
      const parsed = full ? CreateOrderResponse.safeParse(orderShape(full)) : { success: false as const };
      if (parsed.success) {
        res.status(201).json(parsed.data);
      } else {
        logger.warn({
          event: "order_response_parse_failed",
          orderId: result.order.id,
        }, "order response parse failed; returning created order");
        const fallback = CreateOrderResponse.safeParse(createdOrderFallback(result));
        res.status(201).json(fallback.success ? fallback.data : createdOrderFallback(result));
      }
    } catch (error) {
      logger.warn({
        event: "order_response_serialize_failed",
        orderId: result.order.id,
        pgCode: pgCode(error),
        message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      }, "order response serialize failed; returning created order");
      res.status(201).json(createdOrderFallback(result));
    }
    void processOrderEmails();
  } catch (error) {
    sendOrderCreateError(res, error);
  }
});

function publicBase(req: { protocol: string; get(name: string): string | undefined }, envName: "STOREFRONT_PUBLIC_URL" | "PUBLIC_APP_URL"): string {
  return resolveConfiguredPublicOrigin(envName, process.env, {
    protocol: req.protocol,
    host: req.get("host"),
  });
}

function sendPayTokenError(res: Response, error: unknown): boolean {
  if (error instanceof PaymentGatewayError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return true;
  }
  return false;
}

router.get("/pay/:token", rateLimit({ name: "payment-link-get", windowMs: 60_000, max: 30 }), async (req, res): Promise<void> => {
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  try {
    res.json(await inspectPublicPaymentLink(token ?? ""));
  } catch (error) {
    if (sendPayTokenError(res, error)) return;
    throw error;
  }
});

router.post("/pay/:token/checkout", rateLimit({ name: "payment-link-checkout", windowMs: 60_000, max: 12 }), async (req, res): Promise<void> => {
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  try {
    const session = await startPaymentLinkCheckout({
      rawToken: token ?? "",
      storefrontBase: publicBase(req, "STOREFRONT_PUBLIC_URL"),
      apiBase: publicBase(req, "PUBLIC_APP_URL"),
    });
    res.json(session);
  } catch (error) {
    if (sendPayTokenError(res, error)) return;
    throw error;
  }
});

router.post("/pay/:token/sync", rateLimit({ name: "payment-link-sync", windowMs: 60_000, max: 20 }), async (req, res): Promise<void> => {
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  try {
    res.json(await syncPaymentLink({ rawToken: token ?? "" }));
  } catch (error) {
    if (sendPayTokenError(res, error)) return;
    throw error;
  }
});

router.post("/orders/:id/payment", async (req, res): Promise<void> => {
  const body = StartOrderPaymentBody.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: publicValidationError("Datos de pago inválidos", body.error.message) });
    return;
  }
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const order = await findOrderWithItems(orderId);
  const user = await getRequestUser(req);
  const canAccess =
    order &&
    ((order.userId != null && order.userId === user?.id) ||
      secretsMatch(order.guestAccessToken, body.data.guestAccessToken));
  if (!canAccess || !order) { res.status(404).json({ error: "Order not found" }); return; }
  const provider = order.paymentMethod === "PAYPAL"
    ? "PAYPAL"
    : order.paymentMethod === "MERCADO_PAGO" || order.paymentMethod === "ONLINE"
      ? "MERCADO_PAGO"
      : null;
  if (!provider) {
    res.status(400).json({ error: "This order does not use an online payment provider", code: "PAYMENT_METHOD_NOT_ONLINE" });
    return;
  }
  try {
    const credentials = await loadExecutableGatewayCredentials(provider);
    const session = await startGatewayCheckout({
      orderId: order.id,
      storefrontBase: publicBase(req, "STOREFRONT_PUBLIC_URL"),
      apiBase: publicBase(req, "PUBLIC_APP_URL"),
      credentials,
    });
    res.json(StartOrderPaymentResponse.parse(session));
  } catch (error) {
    if (error instanceof PaymentGatewayError) {
      if (error.code === "PAYMENT_PROVIDER_NOT_CONFIGURED") {
        res.status(503).json(StartOrderPaymentResponse.parse({ error: error.message, code: "PAYMENT_PROVIDER_NOT_CONFIGURED" }));
        return;
      }
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

function extraCheckoutId(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ["providerCheckoutId", "checkoutId", "token"]) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length < 8 || trimmed.length > 30) continue;
    if (/^[a-f0-9]{32,}$/i.test(trimmed)) continue;
    return trimmed;
  }
  return undefined;
}

async function sendPaymentSync(req: Request, res: Response, guestToken?: string): Promise<void> {
  try {
    const body = StartOrderPaymentBody.safeParse(req.body ?? {});
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const order = await findOrderWithItems(orderId ?? "");
    const user = guestToken
      ? undefined
      : await getRequestUser(req).catch(() => undefined);
    const accessToken = guestToken ?? body.data.guestAccessToken;
    const canAccess =
      order &&
      ((order.userId != null && order.userId === user?.id) ||
        secretsMatch(order.guestAccessToken, accessToken));
    if (!canAccess || !order) { res.status(404).json({ error: "Order not found" }); return; }
    const provider = order.paymentMethod === "PAYPAL"
      ? "PAYPAL"
      : order.paymentMethod === "MERCADO_PAGO" || order.paymentMethod === "ONLINE"
        ? "MERCADO_PAGO"
        : null;
    if (!provider) {
      res.status(400).json({ error: "This order does not use an online payment provider", code: "PAYMENT_METHOD_NOT_ONLINE" });
      return;
    }
    const credentials = await loadExecutableGatewayCredentials(provider);
    const result = await reconcileGatewayPayment({
      orderId: order.id,
      credentials,
      checkoutId: extraCheckoutId(req.body),
    });
    res.json({
      applied: result.applied,
      reason: result.reason,
      paymentStatus: result.paymentStatus,
    });
  } catch (error) {
    if (res.headersSent) return;
    if (error instanceof PaymentGatewayError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    logger.error({
      event: "payment_sync_failed",
      orderId: Array.isArray(req.params.id) ? req.params.id[0] : req.params.id,
      pgCode: pgCode(error),
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
    }, "payment sync failed");
    res.status(500).json({ error: "No se pudo confirmar el pago", code: "PAYMENT_SYNC_FAILED" });
  }
}

router.post("/orders/:id/payment/sync", (req, res) => sendPaymentSync(req, res));
router.post("/guest/orders/:id/:token/payment/sync", (req, res) => {
  const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  return sendPaymentSync(req, res, token);
});

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

router.post(
  "/webhooks/payments/:provider",
  rateLimit({ name: "payment-webhook", windowMs: 60_000, max: 120 }),
  async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.provider) ? req.params.provider[0] : req.params.provider;
  const provider = gatewayCodeFromPath(raw ?? "");
  if (!provider) { res.status(404).json({ error: "Unknown provider" }); return; }
  let credentials: GatewayCredentials;
  try {
    credentials = await loadExecutableGatewayCredentials(provider);
  } catch (error) {
    if (error instanceof PaymentGatewayError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
  const headers = Object.fromEntries(
    Object.entries(req.headers).map(([key, value]) => [key.toLowerCase(), headerValue(value)]),
  );
  const query = Object.fromEntries(
    Object.entries(req.query).flatMap(([key, value]) => {
      if (typeof value === "string") return [[key, value]];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return Object.entries(value).flatMap(([child, nested]) =>
          typeof nested === "string" ? [[`${key}.${child}`, nested]] : [],
        );
      }
      return [];
    }),
  );
  const rawBody = (req as typeof req & { rawBody?: string }).rawBody;
  let webhookBody: unknown = req.body;
  if (typeof rawBody === "string" && rawBody.trim()) {
    try { webhookBody = JSON.parse(rawBody); } catch { webhookBody = req.body; }
  }
  try {
    const result = await applyGatewayWebhook({
      provider,
      credentials,
      request: { headers, body: webhookBody, query },
    });
    res.json({ received: true, applied: result.applied, reason: result.reason });
  } catch (error) {
    if (error instanceof PaymentGatewayError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

async function sendOrder(req: any, res: any, guest = false, mode: "details" | "receipt" | "confirmation" = "details"): Promise<void> {
  const p = (guest ? GetGuestOrderDetailsParams : GetOrderDetailsParams).safeParse(req.params); if (!p.success) { res.status(400).json({ error: p.error.message }); return; }
  const token = guest ? (p.data as { id: string; token: string }).token : undefined;
  try {
    const order = await findOrderWithItems(p.data.id); if (!order || (guest ? !secretsMatch(order.guestAccessToken, token) : (await getRequestUser(req))?.id !== order.userId)) { res.status(404).json({ error: "Order not found" }); return; }
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (mode !== "details") {
      const [branch] = await db.select().from(branchesTable).where(eq(branchesTable.id, order.branchId));
      if (mode === "confirmation") {
        let notifications;
        try { notifications = await orderEmailStatus(order.id); }
        catch { notifications = { customer: { status: "unavailable" }, branch: { status: "unavailable" } }; }
        res.json({ branchName: branch?.name, branchAddress: branch?.address, branchPhone: branch?.phone, notifications }); return;
      }
      const pdf = await buildReceiptPdf(receiptSnapshot(order, branch));
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${receiptFilename(order)}"`);
      res.send(pdf); return;
    }
    const [payment] = await db
      .select({
        providerCheckoutId: orderPaymentsTable.providerCheckoutId,
        providerPaymentId: orderPaymentsTable.providerPaymentId,
        environment: orderPaymentsTable.environment,
      })
      .from(orderPaymentsTable)
      .where(eq(orderPaymentsTable.orderId, order.id))
      .orderBy(desc(orderPaymentsTable.id))
      .limit(1);
    const payload = serializeStorefrontOrderDetails(order, order.items, order.branchName, payment);
    const schema = guest ? GetGuestOrderDetailsResponse : GetOrderDetailsResponse;
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      logger.warn({
        event: "order_details_parse_failed",
        orderId: order.id,
        issues: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 12),
      }, "order details parse failed; returning serialized order");
      res.json(payload);
      return;
    }
    res.json(parsed.data);
  } catch (error) {
    logger.error({
      event: "order_details_failed",
      orderId: p.data.id,
      pgCode: pgCode(error),
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
    }, "order details failed");
    res.status(500).json({ error: "No se pudo cargar el pedido" });
  }
}
router.get("/orders/:id/receipt.pdf", requireAuth, (req, res) => sendOrder(req, res, false, "receipt"));
router.get("/guest/orders/:id/:token/receipt.pdf", (req, res) => sendOrder(req, res, true, "receipt"));
router.get("/orders/:id/confirmation", requireAuth, (req, res) => sendOrder(req, res, false, "confirmation"));
router.get("/guest/orders/:id/:token/confirmation", (req, res) => sendOrder(req, res, true, "confirmation"));
router.get("/orders/:id", requireAuth, (req, res) => sendOrder(req, res));
router.get("/guest/orders/:id/:token", (req, res) => sendOrder(req, res, true));
router.post("/auth/local-login", rateLimit({ name: "local-login", windowMs: 15 * 60_000, max: 10 }), async (req, res): Promise<void> => {
  const localDev = process.env.LOCAL_DEV_AUTH?.trim().toLowerCase();
  if (process.env.NODE_ENV !== "development" || (localDev !== "1" && localDev !== "true")) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const identifier = String(req.body?.identifier ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (!identifier || !password) {
    res.status(400).json({ error: "Escribe usuario y contraseña." });
    return;
  }
  const user = await findUserByIdentifier(identifier);
  if (!user || user.role === "customer" || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: "Usuario o contraseña incorrectos." });
    return;
  }
  res.json({
    token: `local-dev:${user.id}`,
    user: {
      id: user.id,
      email: user.email,
      username: user.username ?? null,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
    },
  });
});

router.post("/auth/resolve-username", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const body = ResolveStaffUsernameBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Escribe un usuario y una contraseña válidos." });
    return;
  }
  try {
    const result = await resolveStaffUsername(body.data.username, body.data.password);
    if (result.status === "limited") {
      res.status(429).json({ error: "Demasiados intentos. Intenta de nuevo más tarde." });
      return;
    }
    if (result.status === "invalid") {
      res.status(401).json({ error: "Usuario o contraseña incorrectos." });
      return;
    }
    res.json(ResolveStaffUsernameResponse.parse({ email: result.email }));
  } catch (error) {
    req.log.error({ error }, "Unable to verify staff username");
    res.status(503).json({ error: "No se pudo verificar el usuario. Intenta de nuevo más tarde." });
  }
});

router.post("/auth/password-reset/request", rateLimit({ name: "password-reset-request", windowMs: 15 * 60_000, max: 8 }), async (req, res): Promise<void> => {
  const body = RequestPasswordResetBody.safeParse(req.body);
  if (!body.success || !body.data.identifier.trim()) {
    res.status(400).json({ error: "Escribe tu usuario o correo." });
    return;
  }
  const result = await requestPasswordReset(body.data.identifier);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result);
});

router.post("/auth/password-reset/confirm", rateLimit({ name: "password-reset-confirm", windowMs: 15 * 60_000, max: 8 }), async (req, res): Promise<void> => {
  const body = ConfirmPasswordResetBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enlace o contraseña no válidos." });
    return;
  }
  const result = await confirmPasswordReset({
    token: body.data.token,
    password: body.data.password,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

router.get("/me", requireAuth, async (req, res): Promise<void> => { const u = await getRequestUser(req); res.json(GetMeResponse.parse(u)); });
router.patch("/me", requireAuth, async (req, res): Promise<void> => { const b = UpdateMeBody.safeParse(req.body); if (!b.success) { res.status(400).json({ error: b.error.message }); return; } const u = await getRequestUser(req); const [updated] = await db.update(usersTable).set(b.data).where(eq(usersTable.id, u!.id)).returning(); res.json(UpdateMeResponse.parse(updated)); });
router.get("/me/orders", requireAuth, async (req, res): Promise<void> => {
  const u = await getRequestUser(req);
  const rows = await db.select({
    id: ordersTable.id,
    orderNumber: ordersTable.orderNumber,
    status: ordersTable.status,
    total: ordersTable.total,
    createdAt: ordersTable.createdAt,
    scheduledStart: ordersTable.scheduledStart,
    branchId: ordersTable.branchId,
    branchName: branchesTable.name,
    customerName: ordersTable.customerName,
    customerEmail: ordersTable.customerEmail,
    customerPhone: ordersTable.customerPhone,
    fulfillmentMethod: ordersTable.fulfillmentMethod,
  })
    .from(ordersTable)
    .innerJoin(branchesTable, eq(ordersTable.branchId, branchesTable.id))
    .where(eq(ordersTable.userId, u!.id))
    .orderBy(desc(ordersTable.createdAt));
  res.json(ListMyOrdersResponse.parse(rows));
});

export default router;
