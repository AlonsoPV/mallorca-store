import { buildReceiptPdf, receiptFilename } from "./order-receipt.mjs";
import { receiptSnapshot } from "../../lib/purchase-result.mjs";
import { previewOrderEmails, previewEmailStatus } from "./local-order-emails.mjs";
import { exportLocalProducts, previewLocalProducts, importLocalProducts } from "./local-product-transfer.mjs";
import { handleRoleAccess } from "./local-role-access.mjs";
import { catalogMailboxes, isMailboxRole, parseMailboxUpdate } from "./mailbox-config.mjs";
import { isPdfBuffer, parseMenuKey, pdfContentDisposition, safePdfName } from "./store-menu.mjs";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
/**
 * Lightweight local API mock for Windows/dev without Postgres.
 * Serves the storefront + local-dev auth endpoints the Vite app expects on :8080.
 *
 *   node artifacts/api-server/local-mock-server.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, URL } from "node:url";

const PORT = Number(process.env.PORT || 8080);

/** In-memory object store for local image uploads (mock only). */
const localObjects = new Map();
const productImportAttempts = new Map();

function isMockConfirmedSale(order) {
  const status = order.paymentStatus || "unpaid";
  if (!["paid", "refunded", "partially_refunded"].includes(status)) return false;
  if (String(order.paymentLinkUrl || "").includes("sandbox")) return false;
  if (order.paymentEnvironment === "sandbox") return false;
  const method = order.paymentMethod || "";
  if (["PAYPAL", "MERCADO_PAGO", "PAYMENT_LINK", "ONLINE"].includes(method)) {
    return (
      order.paymentEnvironment === "live" &&
      Boolean(order.providerPaymentId || order.providerCheckoutId || order.paymentReference) &&
      Boolean(order.paidAt)
    );
  }
  return Boolean(order.paidAt);
}

function mockSaleGross(order) {
  const paid = Number(order.amountPaid || 0);
  return paid > 0 ? paid : Number(order.total || 0);
}

const hours = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
].map((day, index) => ({
  day,
  label: ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"][index],
  open: "08:00",
  close: "21:00",
  closed: false,
}));

function itemLeadMinutes(input) {
  const fromHours = Math.max(0, Math.round((input.minimumLeadTimeHours ?? 0) * 60));
  const fromPrep = Math.max(
    0,
    input.itemPreparationTimeMinutes ?? input.branchPreparationTimeMinutes ?? 0,
  );
  return Math.max(fromHours, fromPrep);
}

function cartLeadMinutes(items, branchPreparationTimeMinutes) {
  const floor = Math.max(0, branchPreparationTimeMinutes);
  return items.reduce(
    (max, item) =>
      Math.max(
        max,
        itemLeadMinutes({
          minimumLeadTimeHours: item.minimumLeadTimeHours,
          itemPreparationTimeMinutes: item.itemPreparationTimeMinutes,
          branchPreparationTimeMinutes: floor,
        }),
      ),
    floor,
  );
}

function isReadyForLead(scheduledStart, leadMinutes, now = Date.now()) {
  const at = scheduledStart instanceof Date ? scheduledStart.getTime() : Number(scheduledStart);
  if (!Number.isFinite(at)) return false;
  return at >= now + Math.max(0, leadMinutes) * 60_000;
}

function leadRequirementReason(leadMinutes) {
  const minutes = Math.max(0, Math.round(leadMinutes));
  if (minutes < 60) return `Requiere ${minutes} min de preparación.`;
  return `Requiere ${Math.ceil(minutes / 60)} h de preparación.`;
}

function mockMexicoWeekday(date) {
  return new Date(`${date}T12:00:00Z`)
    .toLocaleDateString("en-US", { weekday: "long", timeZone: "America/Mexico_City" })
    .toLowerCase();
}

function mockSlotTimes(method) {
  return method === "delivery"
    ? ["12:00", "14:00", "16:00", "18:00"]
    : ["10:00", "12:00", "14:00", "16:00", "18:00"];
}

function mockFulfillmentSlots(branchRow, date, method, cartLead, now = Date.now()) {
  const weekday = mockMexicoWeekday(date);
  const dayHours = (branchRow.hours || []).find((entry) => entry.day.toLowerCase() === weekday)
    ?? { open: "08:00", close: "21:00", closed: false };
  if (dayHours.closed) return [];
  const deliveryMinutes = method === "delivery" ? Number(branchRow.deliveryTimeMinutes) || 0 : 0;
  const prep = Number(branchRow.preparationTimeMinutes) || 0;
  const leadMinutes = Math.max(cartLead, prep) + deliveryMinutes;
  const open = new Date(`${date}T${dayHours.open}:00-06:00`).getTime();
  const close = new Date(`${date}T${dayHours.close}:00-06:00`).getTime();
  const anchor = open + (prep + deliveryMinutes) * 60_000;
  const earliest = Math.max(anchor, now + leadMinutes * 60_000);
  return mockSlotTimes(method)
    .map((time) => {
      const start = new Date(`${date}T${time}:00-06:00`);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      const available =
        Number.isFinite(start.getTime()) &&
        start.getTime() >= earliest &&
        start.getTime() + 60 * 60 * 1000 <= close;
      return {
        start: start.toISOString(),
        end: end.toISOString(),
        available,
        remainingCapacity: available ? (method === "delivery" ? 4 : 8) : 0,
      };
    })
    .filter((slot) => slot.available);
}

function branch(id, name, slug, shortName, neighborhood) {
  const street = `Av. Ejemplo`;
  const externalNumber = `${id}00`;
  const borough = "Miguel Hidalgo";
  const city = "Ciudad de México";
  const state = "CDMX";
  const postalCode = "11000";
  const country = "MX";
  const address = [street, externalNumber].filter(Boolean).join(" ")
    + `, ${neighborhood}, ${borough}, ${city}, ${state}, ${postalCode}, ${country}`;
  const branchImages = {
    lomas: "/images/lomas-sucursal.webp",
    reforma: "/images/reforma-sucursal.webp",
  };
  const stock = (n) => `/images/stock/temporada-${String(n).padStart(2, "0")}.webp`;
  const branchGalleries = {
    lomas: ["/images/lomas-sucursal.webp", "/images/pasteleria-mallorca-1.webp", "/images/pasteleria-mallorca-4.webp", stock(1), stock(2), stock(3), stock(4), stock(6)],
    reforma: ["/images/reforma-sucursal.webp", "/images/reforma-sucursal-alt.webp", "/images/pasteleria-mallorca-2.webp", stock(7), stock(8), stock(9), stock(10), stock(11)],
  };
  return {
    id,
    name,
    slug,
    shortName,
    description: `Sucursal ${shortName} — datos mock para desarrollo local.`,
    street,
    externalNumber,
    internalNumber: null,
    address,
    neighborhood,
    borough,
    city,
    state,
    postalCode,
    country,
    latitude: 19.43,
    longitude: -99.2,
    phone: "5550000000",
    whatsapp: "+525550000000",
    email: `${slug}@mallorca.local`,
    mapsUrl: "https://maps.google.com",
    openTableUrl: null,
    instagramUrl: null,
    imageUrl: branchImages[slug] || "/images/pasteleria-mallorca-3.webp",
    gallery: branchGalleries[slug] || [],
    hours,
    pickupAvailable: true,
    deliveryAvailable: true,
    deliveryRadiusKm: 8,
    minimumOrder: 250,
    freeDeliveryFrom: null,
    preparationTimeMinutes: 60,
    deliveryTimeMinutes: 90,
    pickupSlotIntervalMinutes: 30,
    pickupSlotCapacity: 8,
    deliveryFee: 90,
    active: true,
    status: "active",
    branchCode: shortName.slice(0, 3).toUpperCase(),
    featured: false,
    ordersToday: id === 2 ? 14 : 9,
    alertsOpen: id === 2 ? 3 : 1,
    primaryResponsible: {
      userId: id === 1 ? "user_mgr_lomas" : "user_mgr_reforma",
      name: id === 1 ? "Carlos Ruiz" : "Ana Pérez",
      email: `mgr${id}@mallorca.local`,
      role: "branch_manager",
    },
  };
}

function buildMockFormattedAddress(parts) {
  const line1 = [parts.street, parts.externalNumber, parts.internalNumber ? `Int. ${parts.internalNumber}` : null]
    .filter(Boolean)
    .join(" ");
  const rest = [
    parts.neighborhood,
    parts.borough,
    parts.city,
    parts.state,
    parts.postalCode,
    parts.country,
  ]
    .filter(Boolean)
    .join(", ");
  const built = [line1, rest].filter(Boolean).join(", ");
  return built || parts.address || "";
}

const branches = [
  branch(1, "Mallorca Lomas", "lomas", "Lomas", "Lomas de Chapultepec"),
  branch(2, "Mallorca Reforma", "reforma", "Reforma", "Juárez"),
];

const categories = [
  {
    id: 1,
    name: "Pasteles",
    slug: "pasteles",
    description: "Pastelería clásica",
    imageUrl: "/images/mallorca-chocolate-cake.jpg",
    productCount: 2,
  },
  {
    id: 2,
    name: "Bollería",
    slug: "bolleria",
    description: "Horneado del día",
    imageUrl: "/images/mallorca-bolleria.jpg",
    productCount: 1,
  },
];

function availability(branchId, branchSlug, branchName, price, extra = {}) {
  const inventory = extra.inventory ?? 25;
  return {
    branchId,
    branchSlug,
    branchName,
    available: extra.available ?? true,
    inventory,
    physicalStock: inventory,
    reservedStock: extra.reservedStock ?? 0,
    availableStock: Math.max(0, inventory - (extra.reservedStock ?? 0)),
    minStock: extra.minStock ?? 3,
    criticalStock: extra.criticalStock ?? 1,
    autoAlertEnabled: extra.autoAlertEnabled !== false,
    alertState: extra.alertState ?? (inventory <= 0 ? "OUT_OF_STOCK" : "NORMAL"),
    price,
    salePrice: extra.salePrice ?? null,
    priceOverride: extra.priceOverride ?? null,
    salePriceOverride: extra.salePriceOverride ?? null,
    preparationTimeMinutes: extra.preparationTimeMinutes ?? 60,
    pickupAvailable: extra.pickupAvailable !== false,
    deliveryAvailable: extra.deliveryAvailable !== false,
    promotion: extra.promotion ?? null,
  };
}

const products = [
  {
    id: 1,
    sku: "PSK-001",
    name: "Pastel de Chocolate",
    slug: "pastel-chocolate",
    shortDescription: "Bizcocho húmedo con ganache.",
    price: 680,
    salePrice: null,
    categoryName: "Pasteles",
    categorySlug: "pasteles",
    categories: [
      { id: 1, name: "Pasteles", slug: "pasteles", isPrimary: true },
      { id: 2, name: "Bollería", slug: "bolleria", isPrimary: false },
    ],
    tags: ["Chocolate", "Regalo"],
    crossSellProductIds: [3],
    imageUrl: "/images/panettone-chocolate.webp",
    gallery: [12, 13, 14, 15].map((n) => `/images/stock/temporada-${String(n).padStart(2, "0")}.webp`),
    featured: true,
    seasonal: false,
    minimumLeadTimeHours: 4,
    availability: [
      availability(1, "lomas", "Mallorca Lomas", 680),
      availability(2, "reforma", "Mallorca Reforma", 680),
    ],
  },
  {
    id: 2,
    sku: "PAN-001",
    name: "Panettone Clásico",
    slug: "panettone-clasico",
    shortDescription: "Masa madre y frutas confitadas.",
    price: 520,
    salePrice: 480,
    categoryName: "Pasteles",
    categorySlug: "pasteles",
    categories: [{ id: 1, name: "Pasteles", slug: "pasteles", isPrimary: true }],
    tags: ["Navidad", "Temporada"],
    crossSellProductIds: [1, 3],
    imageUrl: "/images/panettone-tradicional.webp",
    gallery: [16, 17, 18, 19].map((n) => `/images/stock/temporada-${String(n).padStart(2, "0")}.webp`),
    featured: true,
    seasonal: true,
    minimumLeadTimeHours: 6,
    availability: [
      availability(1, "lomas", "Mallorca Lomas", 520),
      availability(2, "reforma", "Mallorca Reforma", 520),
    ],
  },
  {
    id: 3,
    sku: "BOL-001",
    name: "Croissant de Mantequilla",
    slug: "croissant-mantequilla",
    shortDescription: "Hojaldre laminado a mano.",
    price: 55,
    salePrice: null,
    categoryName: "Bollería",
    categorySlug: "bolleria",
    categories: [{ id: 2, name: "Bollería", slug: "bolleria", isPrimary: true }],
    tags: [],
    crossSellProductIds: [],
    imageUrl: "/images/pasteleria-mallorca-4.webp",
    gallery: [20, 21, 22, 23].map((n) => `/images/stock/temporada-${String(n).padStart(2, "0")}.webp`),
    featured: true,
    seasonal: false,
    minimumLeadTimeHours: 0,
    availability: [
      availability(1, "lomas", "Mallorca Lomas", 55),
      availability(2, "reforma", "Mallorca Reforma", 55, { inventory: 1, alertState: "LOW_STOCK" }),
    ],
  },
];

let nextProductId = products.length + 1;
let nextPromotionId = 2;
const promotionsByProduct = new Map([
  [
    2,
    [
      {
        id: 1,
        name: "Temporada panettone",
        type: "amount",
        value: 40,
        startsAt: "2026-09-01T00:00:00.000Z",
        endsAt: "2026-12-31T00:00:00.000Z",
        status: "active",
        finalPrice: 480,
        savings: 40,
        branchIds: [],
        createdAt: "2026-09-01T00:00:00.000Z",
        createdBy: "user_local_dev_admin",
        cancelledAt: null,
        cancelledBy: null,
      },
    ],
  ],
]);

function hydrateCatalogPricing() {
  for (const product of products) {
    const active = (promotionsByProduct.get(product.id) ?? []).find((item) => item.status === "active");
    for (const row of product.availability) {
      if (row.salePrice == null && product.salePrice != null) {
        row.salePrice = product.salePrice;
      }
      if (active) {
        row.promotion = {
          id: active.id,
          name: active.name,
          type: active.type,
          value: active.value,
          startsAt: active.startsAt,
          endsAt: active.endsAt,
          status: active.status,
          finalPrice: active.finalPrice,
          savings: active.savings,
          branchIds: active.branchIds,
        };
        row.salePrice = active.finalPrice;
      }
    }
  }
}
hydrateCatalogPricing();

function toAdminProductDetail(product) {
  return {
    ...product,
    description: product.description ?? product.shortDescription,
    gallery: product.gallery ?? [],
    ingredients: product.ingredients ?? null,
    allergens: product.allergens ?? null,
    conservation: product.conservation ?? null,
    weight: product.weight ?? null,
    portions: product.portions ?? null,
    variants: product.variants ?? [],
    tags: product.tags ?? [],
    status: product.status ?? "active",
    featured: Boolean(product.featured),
    seasonal: Boolean(product.seasonal),
    crossSellProductIds: product.crossSellProductIds ?? [],
  };
}

function applyBranchConfigurations(product, configurations) {
  if (!Array.isArray(configurations)) return product.availability;
  const byId = new Map(product.availability.map((row) => [row.branchId, row]));
  for (const config of configurations) {
    const branchRow = branches.find((item) => item.id === Number(config.branchId));
    if (!branchRow) continue;
    const previous = byId.get(branchRow.id) ?? availability(branchRow.id, branchRow.slug, branchRow.name, product.price);
    const inventory = config.inventory ?? previous.inventory;
    byId.set(branchRow.id, {
      ...previous,
      available: config.available ?? previous.available,
      inventory,
      physicalStock: inventory,
      reservedStock: previous.reservedStock ?? 0,
      availableStock: Math.max(0, inventory - (previous.reservedStock ?? 0)),
      minStock: config.minStock ?? previous.minStock,
      criticalStock: config.criticalStock === undefined ? previous.criticalStock : config.criticalStock,
      autoAlertEnabled: config.autoAlertEnabled ?? previous.autoAlertEnabled,
      priceOverride: config.priceOverride === undefined ? previous.priceOverride : config.priceOverride,
      salePriceOverride: config.salePriceOverride === undefined ? previous.salePriceOverride : config.salePriceOverride,
      pickupAvailable: config.pickupAvailable ?? previous.pickupAvailable,
      deliveryAvailable: config.deliveryAvailable ?? previous.deliveryAvailable,
      preparationTimeMinutes: config.preparationTimeMinutes ?? previous.preparationTimeMinutes,
      price: config.priceOverride ?? product.price,
    });
  }
  return [...byId.values()];
}

const carts = new Map();
let cartItemSeq = 1;

function cartLeadMinutesForCart(cart) {
  const branchPrep = Number(cart.branch?.preparationTimeMinutes) || 0;
  return cartLeadMinutes(
    cart.items.map((item) => {
      const product = products.find((row) => row.id === item.productId);
      const availability = product?.availability?.find((row) => row.branchId === cart.branch.id);
      return {
        minimumLeadTimeHours: product?.minimumLeadTimeHours ?? 0,
        itemPreparationTimeMinutes: availability?.preparationTimeMinutes,
      };
    }),
    branchPrep,
  );
}

function cartView(cart) {
  cart.items = cart.items.filter((item) => {
    const product = products.find((row) => row.id === item.productId);
    return Boolean(product) && (product.status ?? "active") === "active";
  });
  const liveBranch = branches.find((row) => row.id === cart.branch?.id);
  if (liveBranch) cart.branch = liveBranch;
  const subtotal = cart.items.reduce((sum, item) => sum + item.lineTotal, 0);
  const quantity = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    id: cart.id,
    branch: cart.branch,
    items: cart.items,
    subtotal,
    quantity,
    maxLeadTimeMinutes: cartLeadMinutesForCart(cart),
  };
}

function productSellable(product, branchId) {
  const row = product.availability.find((item) => item.branchId === branchId);
  return row?.inventory ?? 0;
}

if (process.env.NODE_ENV === "production") {
  console.error("[local-mock-api] refuse to run when NODE_ENV=production");
  process.exit(1);
}

const localUser = {
  id: "user_local_dev_admin",
  email: "local-admin@mallorca.local",
  username: "alonso",
  password: null,
  firstName: "Admin",
  lastName: "Local",
  phone: null,
  role: "admin",
};

const mockUsers = [
  localUser,
  {
    id: "user_mgr_lomas",
    email: "mgr1@mallorca.local",
    username: "carlos_ruiz",
    password: null,
    firstName: "Carlos",
    lastName: "Ruiz",
    phone: null,
    role: "branch_manager",
  },
  {
    id: "user_mgr_reforma",
    email: "mgr2@mallorca.local",
    username: "ana_perez",
    password: null,
    firstName: "Ana",
    lastName: "Pérez",
    phone: null,
    role: "branch_manager",
  },
];

const passwordResetTokens = new Map();

function hashMockResetToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

async function previewPasswordResetEmail(user, resetUrl) {
  const directory = new URL("../../.local/password-reset-previews/", import.meta.url);
  await mkdir(directory, { recursive: true });
  const id = user.id.replace(/[^a-z0-9_-]+/gi, "_");
  await writeFile(
    fileURLToPath(new URL(`${id}.html`, directory)),
    `<p>Hola ${user.firstName || user.username || user.email},</p><p><a href="${resetUrl}">Restablecer contraseña</a></p>`,
    "utf8",
  );
  await writeFile(
    fileURLToPath(new URL(`${id}.json`, directory)),
    JSON.stringify(
      {
        from: "Mallorca Sistema <mallorcasistema@emotionsites.com>",
        email: user.email,
        resetUrl,
        at: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`[local-mock-api] password reset preview → .local/password-reset-previews/${id}.html`);
}

/** @type {Array<{ id: number, branchId: number, userId: string, role: string, isPrimary: boolean, active: boolean }>} */
let branchAssignments = [
  { id: 1, branchId: 1, userId: "user_mgr_lomas", role: "branch_manager", isPrimary: true, active: true },
  { id: 2, branchId: 2, userId: "user_mgr_reforma", role: "branch_manager", isPrimary: true, active: true },
];
let nextAssignmentId = 3;

function findMockUser(userId) {
  return mockUsers.find((u) => u.id === userId) || null;
}

function teamForBranch(branchId) {
  return branchAssignments
    .filter((a) => a.branchId === branchId && a.active !== false)
    .map((a) => {
      const user = findMockUser(a.userId);
      return {
        id: a.id,
        userId: a.userId,
        role: a.role,
        isPrimary: a.isPrimary,
        active: a.active,
        user: user
          ? {
              id: user.id,
              name: `${user.firstName} ${user.lastName}`.trim(),
              email: user.email,
              role: user.role,
            }
          : { id: a.userId, name: a.userId, email: null, role: a.role },
      };
    });
}

function syncPrimaryResponsible(branchId) {
  const idx = branches.findIndex((b) => b.id === branchId);
  if (idx < 0) return;
  const primary = teamForBranch(branchId).find((t) => t.isPrimary);
  if (primary?.user) {
    branches[idx].primaryResponsible = {
      userId: primary.user.id,
      name: primary.user.name,
      email: primary.user.email,
      role: primary.role,
    };
  }
}

const inventoryStock = new Map();

function deriveInventoryStatus(available, minStock, criticalStock) {
  if (available <= 0) return "OUT_OF_STOCK";
  if (criticalStock != null && criticalStock > 0 && available <= criticalStock) return "CRITICAL_STOCK";
  if (minStock > 0 && available <= minStock) return "LOW_STOCK";
  return "NORMAL";
}

function defaultInventoryQty(branchId, productId) {
  const product = products.find((item) => item.id === productId);
  const row = product?.availability.find((item) => item.branchId === branchId);
  if (row) return row.inventory;
  return 20;
}

function getInventoryQty(branchId, productId) {
  const key = `${branchId}:${productId}`;
  if (!inventoryStock.has(key)) inventoryStock.set(key, defaultInventoryQty(branchId, productId));
  return inventoryStock.get(key);
}

function setInventoryQty(branchId, productId, qty) {
  const next = Math.max(0, qty);
  inventoryStock.set(`${branchId}:${productId}`, next);
  const product = products.find((item) => item.id === productId);
  const row = product?.availability.find((item) => item.branchId === branchId);
  if (row) {
    row.inventory = next;
    row.physicalStock = next;
    row.availableStock = Math.max(0, next - (row.reservedStock ?? 0));
  }
}

function makeInventoryRow(branch, product) {
  const avail = product.availability.find((item) => item.branchId === branch.id);
  const inventory = getInventoryQty(branch.id, product.id);
  const minStock = avail?.minStock ?? 5;
  const criticalStock = avail?.criticalStock ?? 2;
  const reserved = avail?.reservedStock ?? 0;
  const available = Math.max(0, inventory - reserved);
  const status = avail?.alertState && avail.alertState !== "NORMAL"
    ? avail.alertState
    : deriveInventoryStatus(available, minStock, criticalStock);
  return {
    branchProduct: {
      id: branch.id * 1000 + product.id,
      branchId: branch.id,
      productId: product.id,
      inventory,
      minStock,
      criticalStock,
      autoAlertEnabled: true,
      alertState: status,
      price: product.price,
      salePrice: product.salePrice,
      available: true,
      preparationTimeMinutes: 60,
    },
    branch,
    product,
    reservedStock: reserved,
    availableStock: available,
    criticalStock,
    autoAlertEnabled: true,
    openAlertCount: status === "NORMAL" ? 0 : 1,
    inventoryStatus: status,
  };
}

function allInventoryRows() {
  const rows = [];
  for (const b of branches) {
    for (const p of products) {
      rows.push(makeInventoryRow(b, p));
    }
  }
  return rows;
}

function atToday(hour, minute = 0) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

function atTomorrow(hour, minute = 0) {
  const d = atToday(hour, minute);
  d.setDate(d.getDate() + 1);
  return d;
}

function makeOrder({
  id,
  orderNumber,
  status,
  branchId,
  customerName,
  customerPhone,
  fulfillmentMethod,
  scheduledStart,
  items,
  total,
  paymentMethod,
  paymentStatus,
  amountPaid,
  productionNotes,
  customerNotes,
  internalNotes,
  orderSource,
}) {
  const branch = branches.find((b) => b.id === branchId);
  const scheduledEnd = new Date(scheduledStart.getTime() + 60 * 60 * 1000);
  const createdAt = new Date(scheduledStart.getTime() - 60 * 60 * 1000);
  const resolvedPaymentMethod =
    paymentMethod ??
    (status === "confirmed" || status === "ready"
      ? "CASH_ON_PICKUP"
      : status === "pending_payment"
        ? "PENDING"
        : "CASH");
  const resolvedPaymentStatus =
    paymentStatus ??
    (resolvedPaymentMethod === "CASH_ON_PICKUP" || status === "pending_payment" || status === "confirmed"
      ? "unpaid"
      : "paid");
  const resolvedAmountPaid =
    amountPaid ??
    (resolvedPaymentStatus === "unpaid" || resolvedPaymentStatus === "processing" ? 0 : total);
  return {
    id,
    orderNumber,
    guestAccessToken: `guest_${id}`,
    orderSource: orderSource ?? "WHATSAPP",
    status,
    paymentStatus: resolvedPaymentStatus,
    paymentMethod: resolvedPaymentMethod,
    amountPaid: resolvedAmountPaid,
    paidAt: resolvedPaymentStatus === "paid" ? createdAt.toISOString() : null,
    fulfillmentMethod,
    scheduledStart: scheduledStart.toISOString(),
    scheduledEnd: scheduledEnd.toISOString(),
    createdAt: createdAt.toISOString(),
    branchId,
    branchName: branch?.name ?? "Sucursal",
    customerName,
    customerEmail: `${customerName.toLowerCase().replace(/\s+/g, ".")}@example.com`,
    customerPhone,
    deliveryAddress: fulfillmentMethod === "delivery" ? "Calle Ejemplo 123, Col. Roma, CP 06700" : null,
    deliveryAddressSnapshot: fulfillmentMethod === "delivery"
      ? {
          street: "Calle Ejemplo",
          externalNumber: "123",
          neighborhood: "Roma",
          postalCode: "06700",
          references: "Portón negro",
        }
      : null,
    customerNotes: customerNotes ?? null,
    productionNotes: productionNotes ?? null,
    internalNotes: internalNotes ?? null,
    subtotal: total,
    promotionDiscountTotal: 0,
    discountAmount: 0,
    couponDiscount: 0,
    deliveryFee: fulfillmentMethod === "delivery" ? 50 : 0,
    total: fulfillmentMethod === "delivery" ? total + 50 : total,
    items: items.map((item) => ({ imageUrl: null, ...item })),
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    audit: [
      {
        id: 1,
        action: "ORDER_CREATED",
        reason: null,
        actorUserId: "user_admin",
        actorName: "Admin",
        createdAt: createdAt.toISOString(),
        payload: null,
      },
      {
        id: 2,
        action: "STATUS_CHANGED",
        reason: null,
        actorUserId: "user_admin",
        actorName: "Admin",
        createdAt: new Date(createdAt.getTime() + 60_000).toISOString(),
        payload: { status },
      },
    ],
  };
}

const orders = [
  makeOrder({
    id: "ord_paypal_unpaid",
    orderNumber: "M-474B00114CB0932B",
    status: "pending_payment",
    paymentMethod: "PAYPAL",
    paymentStatus: "unpaid",
    amountPaid: 0,
    branchId: 1,
    customerName: "Cliente PayPal",
    customerPhone: "5544444444",
    fulfillmentMethod: "delivery",
    scheduledStart: atToday(16, 0),
    total: 600,
    items: [
      { id: 91, productId: 1, variantId: null, sku: "PSK-001", name: "Pastel de Chocolate", variantLabel: null, quantity: 1, unitPrice: 600, lineTotal: 600 },
    ],
  }),
  makeOrder({
    id: "ord_cash_1",
    orderNumber: "CASH1",
    status: "confirmed",
    paymentMethod: "CASH_ON_PICKUP",
    paymentStatus: "unpaid",
    amountPaid: 0,
    branchId: 2,
    customerName: "María Efectivo",
    customerPhone: "5533333333",
    fulfillmentMethod: "pickup",
    scheduledStart: atToday(13, 0),
    total: 680,
    items: [
      { id: 90, productId: 1, variantId: null, sku: "PSK-001", name: "Pastel de Chocolate", variantLabel: null, quantity: 1, unitPrice: 680, lineTotal: 680 },
    ],
  }),
  makeOrder({
    id: "ord_1042",
    orderNumber: "1042",
    status: "ready",
    paymentMethod: "CASH_ON_PICKUP",
    paymentStatus: "unpaid",
    amountPaid: 0,
    branchId: 2,
    customerName: "Ana López",
    customerPhone: "5511111111",
    fulfillmentMethod: "pickup",
    scheduledStart: atToday(12, 0),
    total: 850,
    productionNotes: "Escribir Feliz cumpleaños Ana.",
    items: [
      { id: 1, productId: 3, variantId: null, sku: "BOL-001", name: "Croissant de Mantequilla", variantLabel: null, quantity: 2, listUnitPrice: 55, unitPrice: 55, lineTotal: 110 },
      { id: 2, productId: 2, variantId: null, sku: "PAN-001", name: "Panettone Clásico", variantLabel: null, quantity: 1, listUnitPrice: 520, unitPrice: 370, lineTotal: 370, promotionId: 1 },
      { id: 21, productId: 1, variantId: null, sku: "PSK-001", name: "Pastel de Chocolate", variantLabel: "Mediano", quantity: 1, listUnitPrice: 450, unitPrice: 370, lineTotal: 370 },
    ],
  }),
  makeOrder({
    id: "ord_1043",
    orderNumber: "1043",
    status: "paid",
    branchId: 1,
    customerName: "Carlos Ruiz",
    customerPhone: "5522222222",
    fulfillmentMethod: "delivery",
    scheduledStart: atToday(12, 30),
    total: 680,
    items: [
      { id: 3, productId: 1, variantId: null, sku: "PSK-001", name: "Pastel de Chocolate", variantLabel: null, quantity: 1, unitPrice: 680, lineTotal: 680 },
    ],
  }),
  makeOrder({
    id: "ord_1045",
    orderNumber: "1045",
    status: "preparing",
    branchId: 2,
    customerName: "Ana López",
    customerPhone: "5511111111",
    fulfillmentMethod: "pickup",
    scheduledStart: atToday(14, 0),
    total: 630,
    items: [
      { id: 4, productId: 3, variantId: null, sku: "BOL-001", name: "Croissant de Mantequilla", variantLabel: null, quantity: 2, unitPrice: 55, lineTotal: 110 },
      { id: 5, productId: 2, variantId: null, sku: "PAN-001", name: "Panettone Clásico", variantLabel: null, quantity: 1, unitPrice: 520, lineTotal: 520 },
    ],
  }),
  makeOrder({
    id: "ord_1047",
    orderNumber: "1047",
    status: "paid",
    branchId: 1,
    customerName: "Carlos Ruiz",
    customerPhone: "5522222222",
    fulfillmentMethod: "delivery",
    scheduledStart: atTomorrow(10, 0),
    total: 680,
    items: [
      { id: 6, productId: 1, variantId: null, sku: "PSK-001", name: "Pastel de Chocolate", variantLabel: null, quantity: 1, unitPrice: 680, lineTotal: 680 },
    ],
  }),
];

const ORDER_STATUSES = new Set([
  "pending_payment",
  "confirmed",
  "paid",
  "preparing",
  "ready",
  "completed",
  "cancelled",
]);

function toOrderSummary(order) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    total: order.total,
    createdAt: order.createdAt,
    scheduledStart: order.scheduledStart,
    branchId: order.branchId,
    branchName: order.branchName,
    customerName: order.customerName,
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    fulfillmentMethod: order.fulfillmentMethod,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod ?? null,
    amountPaid: order.amountPaid ?? 0,
    itemCount: order.itemCount,
    items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
  };
}

const paymentMethodConfigs = [
  {
    code: "CASH_ON_PICKUP",
    name: "Efectivo al recoger",
    provider: "CASH_ON_PICKUP",
    enabled: true,
    sortOrder: 10,
    allowPickup: true,
    allowDelivery: false,
    configurationStatus: "configured",
    customerLabel: "Efectivo al recoger",
    customerDescription: "Pagas en sucursal al recoger tu pedido.",
  },
  {
    code: "MERCADO_PAGO",
    name: "Mercado Pago",
    provider: "MERCADO_PAGO",
    enabled: false,
    sortOrder: 20,
    allowPickup: true,
    allowDelivery: true,
    configurationStatus: "not_configured",
    customerLabel: "Mercado Pago",
    customerDescription: "Pago en línea. Disponible cuando el comercio lo configure.",
  },
  {
    code: "PAYPAL",
    name: "PayPal",
    provider: "PAYPAL",
    enabled: false,
    sortOrder: 25,
    allowPickup: true,
    allowDelivery: true,
    configurationStatus: "not_configured",
    customerLabel: "PayPal",
    customerDescription: "Pago en línea con PayPal. Disponible cuando el comercio lo configure.",
  },
];

function blankProvider(provider) {
  return {
    provider,
    sandbox: true,
    configured: false,
    publicKeyMasked: null,
    accessTokenConfigured: false,
    webhookSecretConfigured: false,
    publicKey: "",
    accessToken: "",
    webhookSecret: "",
  };
}

const paymentProviders = {
  MERCADO_PAGO: blankProvider("MERCADO_PAGO"),
  PAYPAL: blankProvider("PAYPAL"),
};

function envProviderSecrets(provider) {
  if (provider === "PAYPAL") {
    return {
      publicKey: String(process.env.PAYPAL_CLIENT_ID || "").trim(),
      secret: String(process.env.PAYPAL_CLIENT_SECRET || "").trim(),
      webhookSecret: String(process.env.PAYPAL_WEBHOOK_ID || "").trim(),
    };
  }
  return {
    publicKey: String(process.env.MERCADOPAGO_PUBLIC_KEY || "").trim(),
    secret: String(process.env.MERCADOPAGO_ACCESS_TOKEN || "").trim(),
    webhookSecret: String(process.env.MERCADOPAGO_WEBHOOK_SECRET || "").trim(),
  };
}

function maskProviderSecret(value) {
  if (!value) return null;
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

function overlayProviderResponse(row) {
  const env = envProviderSecrets(row.provider);
  const publicKey = row.publicKey || env.publicKey;
  const secret = row.accessToken || env.secret;
  const webhookSecret = row.webhookSecret || env.webhookSecret;
  const configured = row.provider === "PAYPAL"
    ? Boolean(publicKey && secret)
    : Boolean(secret);
  const fromAdmin = Boolean(row.publicKey || row.accessToken || row.webhookSecret);
  const fromEnv = Boolean(env.publicKey || env.secret || env.webhookSecret);
  const credentialSource = fromAdmin && fromEnv
    ? "mixed"
    : fromAdmin
      ? "admin"
      : fromEnv
        ? "replit_secrets"
        : "none";
  if (configured) {
    for (const method of paymentMethodConfigs) {
      if (method.provider === row.provider) method.configurationStatus = "configured";
    }
  }
  return {
    provider: row.provider,
    sandbox: true,
    configured,
    publicKeyMasked: maskProviderSecret(publicKey),
    accessTokenConfigured: Boolean(secret),
    webhookSecretConfigured: Boolean(webhookSecret),
    credentialSource,
  };
}

const storedMailboxes = new Map();

function encryptMailboxSecret(plain) {
  return `v1:${Buffer.from(String(plain), "utf8").toString("base64")}`;
}

function mailboxCatalog() {
  return catalogMailboxes([...storedMailboxes.values()]);
}

const menuDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "data", "menus");

function readMenuCatalog() {
  if (!fs.existsSync(menuDir)) return [];
  return fs
    .readdirSync(menuDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(menuDir, name), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function writeMenu(parsed, fileName, data) {
  fs.mkdirSync(menuDir, { recursive: true });
  const meta = {
    key: parsed.key,
    scope: parsed.scope,
    branchId: parsed.branchId,
    fileName: safePdfName(fileName),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(menuDir, `${parsed.key}.pdf`), data);
  fs.writeFileSync(path.join(menuDir, `${parsed.key}.json`), JSON.stringify(meta));
  return meta;
}

function deleteMenu(parsed) {
  for (const ext of [".pdf", ".json"]) {
    const file = path.join(menuDir, `${parsed.key}${ext}`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

function readMenuFile(parsed) {
  const pdfPath = path.join(menuDir, `${parsed.key}.pdf`);
  const metaPath = path.join(menuDir, `${parsed.key}.json`);
  if (!fs.existsSync(pdfPath) || !fs.existsSync(metaPath)) return null;
  return {
    meta: JSON.parse(fs.readFileSync(metaPath, "utf8")),
    data: fs.readFileSync(pdfPath),
  };
}

function canEditMockMenu(req, parsed) {
  const role = req.localUser?.role;
  const global = role === "admin" || role === "operations_manager" || role === "operations" || role === "manager";
  if (parsed.scope === "global") return global;
  return global || role === "staff" || role === "branch_manager";
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  });
  res.end(payload);
}

function serializeMockUser(u) {
  return {
    id: u.id,
    name: `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email,
    email: u.email,
    username: u.username ?? null,
    role: u.role,
    firstName: u.firstName ?? null,
    lastName: u.lastName ?? null,
    phone: u.phone ?? null,
    createdAt: new Date().toISOString(),
  };
}

function normalizeUsername(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

function generateMockUsername(user) {
  const base = normalizeUsername(`${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email?.split("@")[0] || "usuario") || "usuario";
  const suffix = String(Math.floor(100 + Math.random() * 900));
  let candidate = `${base.slice(0, 24)}${suffix}`;
  let i = 1;
  while (mockUsers.some((u) => u.username === candidate && u.id !== user.id)) {
    candidate = `${base.slice(0, 24)}${suffix}${i}`;
    i += 1;
  }
  return candidate;
}

function generateMockPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 12; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function resolveLocalAuthUser(req) {
  if (process.env.NODE_ENV === "production") return null;
  const header = String(req.headers.authorization || "");
  if (header.toLowerCase() === "bearer local-dev") return localUser;
  const match = /^bearer local-dev:(.+)$/i.exec(header);
  if (!match) return null;
  return findMockUser(decodeURIComponent(match[1]));
}

function requireLocalAuth(req, res) {
  const user = resolveLocalAuthUser(req);
  if (user) {
    req.localUser = user;
    return true;
  }
  send(res, 401, { error: "Unauthorized" });
  return false;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function filterProducts(url) {
  let list = products.filter((product) => (product.status ?? "active") === "active");
  const featured = url.searchParams.get("featured");
  const categorySlug = url.searchParams.get("categorySlug");
  const search = url.searchParams.get("search")?.toLowerCase();
  const branchSlug = url.searchParams.get("branchSlug");

  if (featured === "true") list = list.filter((p) => p.featured);
  const seasonal = url.searchParams.get("seasonal");
  if (seasonal === "true") list = list.filter((p) => p.seasonal);
  if (categorySlug) {
    list = list.filter(
      (p) =>
        p.categorySlug === categorySlug ||
        (p.categories ?? []).some((c) => c.slug === categorySlug),
    );
  }
  if (search) {
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(search) ||
        p.shortDescription.toLowerCase().includes(search),
    );
  }
  if (branchSlug) {
    list = list
      .map((p) => ({
        ...p,
        availability: p.availability.filter((a) => a.branchSlug === branchSlug),
      }))
      .filter((p) => p.availability.length > 0);
  }
  const scheduledStart = url.searchParams.get("scheduledStart");
  const includeUnavailable = url.searchParams.get("includeUnavailable") === "true";
  if (scheduledStart) {
    const at = new Date(scheduledStart);
    list = list.map((p) => ({
      ...p,
      availability: p.availability.map((row) => {
        const lead = itemLeadMinutes({
          minimumLeadTimeHours: p.minimumLeadTimeHours,
          itemPreparationTimeMinutes: row.preparationTimeMinutes,
          branchPreparationTimeMinutes: row.preparationTimeMinutes,
        });
        return { ...row, available: Boolean(row.available) && isReadyForLead(at, lead) };
      }),
    }));
  }
  if (branchSlug && !includeUnavailable) {
    list = list.filter((product) => product.availability.some((row) => row.available && (row.inventory ?? 0) > 0));
  }
  return list;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    send(res, 204);
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path.startsWith("/api/admin/")) {
    if (!requireLocalAuth(req, res)) return;
    if (await handleRoleAccess(req, res, path, localUser, send, readJson)) return;
  }


  if (req.method === "GET" && (path === "/api/healthz" || path === "/healthz")) {
    send(res, 200, { status: "ok" });
    return;
  }

  if (req.method === "GET" && path === "/api/checkout/payment-methods") {
    overlayProviderResponse(paymentProviders.PAYPAL);
    overlayProviderResponse(paymentProviders.MERCADO_PAGO);
    for (const method of paymentMethodConfigs) {
      if (method.configurationStatus === "configured") method.enabled = true;
    }
    const fulfillmentMethod = url.searchParams.get("fulfillmentMethod") || "pickup";
    const methods = paymentMethodConfigs.filter((method) => {
      if (!method.enabled || method.configurationStatus !== "configured") return false;
      if (!["CASH_ON_PICKUP", "MERCADO_PAGO", "ONLINE", "PAYPAL"].includes(method.code)) return false;
      if (fulfillmentMethod === "pickup" && !method.allowPickup) return false;
      if (fulfillmentMethod === "delivery" && !method.allowDelivery) return false;
      return true;
    }).map((method) => ({
      code: method.code,
      name: method.name,
      provider: method.provider,
      customerLabel: method.customerLabel,
      customerDescription: method.customerDescription,
      allowPickup: method.allowPickup,
      allowDelivery: method.allowDelivery,
    }));
    send(res, 200, methods);
    return;
  }

  if (req.method === "GET" && path === "/api/catalog/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "access-control-allow-origin": "*",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const listener = (event) => {
      res.write(`event: catalog-change\ndata: ${JSON.stringify(event)}\n\n`);
    };
    catalogListeners.add(listener);
    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 15_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      catalogListeners.delete(listener);
      res.end();
    });
    return;
  }

  if (req.method === "POST" && path === "/api/storage/uploads/request-url") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const objectPath = `/objects/uploads/${id}`;
        const uploadURL = `/api/storage/uploads/put/${id}`;
        send(res, 200, {
          uploadURL,
          objectPath,
          metadata: {
            name: body.name || "upload",
            size: body.size || 0,
            contentType: body.contentType || "application/octet-stream",
          },
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const putMatch = path.match(/^\/api\/storage\/uploads\/put\/([^/]+)$/);
  if (req.method === "PUT" && putMatch) {
    const id = putMatch[1];
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const buffer = Buffer.concat(chunks);
      const contentType = req.headers["content-type"] || "application/octet-stream";
      localObjects.set(id, { buffer, contentType });
      res.writeHead(200, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
      });
      res.end();
    });
    req.on("error", () => send(res, 500, { error: "Upload failed" }));
    return;
  }

  const objectMatch = path.match(/^\/api\/storage\/objects\/uploads\/([^/]+)$/);
  if (req.method === "GET" && objectMatch) {
    const stored = localObjects.get(objectMatch[1]);
    if (!stored) {
      send(res, 404, { error: "Object not found" });
      return;
    }
    res.writeHead(200, {
      "content-type": stored.contentType,
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=3600",
    });
    res.end(stored.buffer);
    return;
  }

  if (req.method === "GET" && path === "/api/branches") {
    send(res, 200, branches);
    return;
  }

  if (req.method === "GET" && path.startsWith("/api/branches/")) {
    const slug = path.slice("/api/branches/".length);
    const found = branches.find((b) => b.slug === slug);
    if (!found) {
      send(res, 404, { error: "Branch not found" });
      return;
    }
    send(res, 200, {
      ...found,
      products: filterProducts(new URL(`http://x/?branchSlug=${slug}`)),
    });
    return;
  }

  if (req.method === "GET" && path === "/api/categories") {
    send(res, 200, categories);
    return;
  }

  if (req.method === "GET" && path === "/api/products") {
    send(res, 200, filterProducts(url));
    return;
  }

  if (req.method === "GET" && path.startsWith("/api/products/")) {
    const slug = decodeURIComponent(path.slice("/api/products/".length).split("?")[0] || "");
    const found = products.find((p) => p.slug === slug);
    if (!found || (found.status ?? "active") !== "active") {
      send(res, 404, { error: "Product not found" });
      return;
    }
    const branchIdParam = url.searchParams.get("branchId");
    const branchId = branchIdParam ? Number(branchIdParam) : undefined;
    const crossSellProductIds = found.crossSellProductIds ?? [];
    const crossSellProducts = crossSellProductIds
      .map((id) => products.find((item) => item.id === id))
      .filter((item) => {
        if (!item || (item.status ?? "active") !== "active") return false;
        if (branchId == null || !Number.isFinite(branchId)) return true;
        return (item.availability || []).some(
          (row) => row.branchId === branchId && row.available && Number(row.inventory || 0) > 0,
        );
      })
      .slice(0, 6)
      .map((item) => ({
        ...item,
        availability:
          branchId != null && Number.isFinite(branchId)
            ? (item.availability || []).filter((row) => row.branchId === branchId)
            : item.availability || [],
      }));
    send(res, 200, {
      ...found,
      description: found.description ?? found.shortDescription,
      gallery: Array.isArray(found.gallery) ? found.gallery : [],
      ingredients: null,
      allergens: null,
      conservation: null,
      weight: null,
      portions: null,
      variants: [],
      tags: found.tags ?? [],
      crossSellProductIds,
      crossSellProducts,
      status: found.status ?? "active",
    });
    return;
  }

  if (req.method === "POST" && path === "/api/cart/session") {
    readJson(req)
      .then((body) => {
        const found = branches.find((b) => b.id === Number(body?.branchId));
        if (!found) {
          send(res, 404, { error: "Branch not found" });
          return;
        }
        const id = `cart_${Date.now()}`;
        const cart = { id, branch: found, items: [] };
        carts.set(id, cart);
        send(res, 200, cartView(cart));
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path.startsWith("/api/cart/") && !path.includes("/items") && !path.includes("/branch-preview")) {
    const id = path.slice("/api/cart/".length);
    const cart = carts.get(id);
    if (!cart) {
      send(res, 404, { error: "Cart not found" });
      return;
    }
    send(res, 200, cartView(cart));
    return;
  }

  if (req.method === "POST" && path.endsWith("/branch-preview") && path.startsWith("/api/cart/")) {
    const id = path.slice("/api/cart/".length, path.indexOf("/branch-preview"));
    const cart = carts.get(id);
    readJson(req)
      .then((body) => {
        const target = branches.find((b) => b.id === Number(body?.branchId));
        if (!cart || !target) {
          send(res, 404, { error: "Cart or branch not found" });
          return;
        }
        const items = cart.items.map((item) => {
          const product = products.find((p) => p.id === item.productId);
          const avail = product?.availability.find((row) => row.branchId === target.id);
          const price = avail?.salePrice ?? avail?.price ?? item.unitPrice;
          return {
            productId: item.productId,
            variantId: item.variantId,
            name: item.name,
            quantity: item.quantity,
            available: Boolean(avail?.available && (avail.inventory ?? 0) >= item.quantity),
            inventory: avail?.inventory ?? 0,
            price: avail?.price ?? item.unitPrice,
            salePrice: avail?.salePrice ?? null,
            unitPrice: item.unitPrice,
          };
        });
        send(res, 200, { branch: target, items, unavailableItems: items.filter((item) => !item.available) });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && /\/api\/cart\/[^/]+\/items$/.test(path)) {
    const id = path.split("/")[3];
    const cart = carts.get(id);
    readJson(req)
      .then((body) => {
        if (!cart) {
          send(res, 404, { error: "Cart not found" });
          return;
        }
        const product = products.find((p) => p.id === Number(body?.productId));
        if (!product) {
          send(res, 409, { error: "Product unavailable" });
          return;
        }
        const existing = cart.items.find((item) => item.productId === product.id && item.variantId == null);
        const resulting = (existing?.quantity ?? 0) + Number(body?.quantity || 1);
        if (resulting > productSellable(product, cart.branch.id)) {
          send(res, 409, { error: "Insufficient inventory" });
          return;
        }
        const price = product.salePrice ?? product.price;
        if (existing) {
          existing.quantity = resulting;
          existing.lineTotal = resulting * existing.unitPrice;
        } else {
          cart.items.push({
            id: cartItemSeq++,
            productId: product.id,
            variantId: null,
            sku: product.sku,
            name: product.name,
            variantLabel: null,
            quantity: resulting,
            unitPrice: price,
            lineTotal: price * resulting,
            imageUrl: product.imageUrl,
          });
        }
        send(res, 200, cartView(cart));
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if ((req.method === "PATCH" || req.method === "DELETE") && /\/api\/cart\/[^/]+\/items\/\d+$/.test(path)) {
    const parts = path.split("/");
    const cart = carts.get(parts[3]);
    const itemId = Number(parts[5]);
    if (!cart) {
      send(res, 404, { error: "Cart not found" });
      return;
    }
    const item = cart.items.find((row) => row.id === itemId);
    if (req.method === "DELETE") {
      cart.items = cart.items.filter((row) => row.id !== itemId);
      send(res, 200, cartView(cart));
      return;
    }
    readJson(req)
      .then((body) => {
        const product = products.find((p) => p.id === item?.productId);
        const quantity = Number(body?.quantity || 0);
        if (!item || !product || quantity > productSellable(product, cart.branch.id)) {
          send(res, 409, { error: "Insufficient inventory or item not found" });
          return;
        }
        item.quantity = quantity;
        item.lineTotal = quantity * item.unitPrice;
        send(res, 200, cartView(cart));
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/fulfillment/delivery-validation") {
    readJson(req)
      .then((body) => {
        const lat = Number(body?.latitude);
        const lng = Number(body?.longitude);
        const eligible = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat - 19.43) < 0.2 && Math.abs(lng + 99.2) < 0.2;
        send(res, 200, {
          eligible,
          distanceKm: eligible ? 1.2 : 18,
          radiusKm: 8,
          deliveryFee: eligible ? 80 : 0,
          reason: eligible ? null : "Tu ubicación está fuera del área de cobertura.",
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/orders") {
    readJson(req)
      .then(async (body) => {
        const cart = carts.get(body?.cartId);
        if (!cart || !cart.items.length) {
          send(res, 409, { error: "Cart is empty" });
          return;
        }
        const subtotal = cart.items.reduce((sum, item) => sum + item.lineTotal, 0);
        const deliveryFee = body?.fulfillmentMethod === "delivery" ? 80 : 0;
        const paymentMethod = body?.paymentMethod
          || (body?.fulfillmentMethod === "pickup" ? "CASH_ON_PICKUP" : "PENDING");
        if (
          body?.fulfillmentMethod === "delivery" &&
          (!paymentMethod || paymentMethod === "PENDING" || paymentMethod === "CASH_ON_PICKUP" || paymentMethod === "CASH")
        ) {
          send(res, 400, { error: "Delivery requires an online payment method", code: "PAYMENT_METHOD_NOT_ALLOWED" });
          return;
        }
        if (paymentMethod === "CASH_ON_PICKUP" && body?.fulfillmentMethod !== "pickup") {
          send(res, 400, { error: "CASH_ON_PICKUP is only available for pickup", code: "PAYMENT_METHOD_NOT_ALLOWED" });
          return;
        }
        const cashPickup = paymentMethod === "CASH_ON_PICKUP";
        const id = `ord_sf_${Date.now()}`;
        const order = {
          id,
          orderNumber: `M-MOCK${String(orders.length + 1).padStart(3, "0")}`,
          guestAccessToken: randomBytes(24).toString("hex"),
          userId: req.headers.authorization === "Bearer local-dev" ? localUser.id : null,
          status: cashPickup ? "confirmed" : "pending_payment",
          paymentStatus: "unpaid",
          paymentMethod,
          amountPaid: 0,
          fulfillmentMethod: body?.fulfillmentMethod || "pickup",
          scheduledStart: body?.scheduledStart || new Date().toISOString(),
          scheduledEnd: body?.scheduledStart || new Date().toISOString(),
          createdAt: new Date().toISOString(),
          branchId: cart.branch.id,
          branchName: cart.branch.name,
          customerName: body?.customerName,
          customerEmail: body?.customerEmail,
          customerPhone: body?.customerPhone,
          deliveryAddress: body?.deliveryAddress ?? null,
          subtotal,
          deliveryFee,
          total: subtotal + deliveryFee,
          items: cart.items,
          itemCount: cart.items.reduce((sum, item) => sum + item.quantity, 0),
        };
        orders.unshift(order);
        carts.delete(cart.id);
        await previewOrderEmails(order, cart.branch, branchAssignments.filter(a => a.branchId === order.branchId).map(a => ({ ...a, email: findMockUser(a.userId)?.email || "" }))).catch(() => console.warn("Could not prepare local email preview"));
        send(res, 201, order);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const startPaymentMatch = path.match(/^\/api\/orders\/([^/]+)\/payment$/);
  if (startPaymentMatch && req.method === "POST") {
    const order = orders.find((item) => item.id === startPaymentMatch[1]);
    if (!order) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    const provider = order.paymentMethod === "PAYPAL"
      ? "PAYPAL"
      : order.paymentMethod === "MERCADO_PAGO" || order.paymentMethod === "ONLINE"
        ? "MERCADO_PAGO"
        : null;
    if (!provider) {
      send(res, 400, { error: "This order does not use an online payment provider", code: "PAYMENT_METHOD_NOT_ONLINE" });
      return;
    }
    const settings = paymentProviders[provider];
    if (!settings?.configured) {
      send(res, 503, { error: "Payment provider is not configured", code: "PAYMENT_PROVIDER_NOT_CONFIGURED" });
      return;
    }
    const redirectUrl = provider === "PAYPAL"
      ? "https://www.sandbox.paypal.com/checkoutnow?token=local-mock"
      : "https://sandbox.mercadopago.com/checkout/v1/redirect?pref_id=local-mock";
    send(res, 200, { provider, redirectUrl, providerReference: "local-mock", mode: "redirect" });
    return;
  }

  const syncPaymentMatch = path.match(/^\/api\/(?:guest\/orders\/([^/]+)\/([^/]+)|orders\/([^/]+))\/payment\/sync$/);
  if (syncPaymentMatch && req.method === "POST") {
    const order = orders.find((item) => item.id === (syncPaymentMatch[1] || syncPaymentMatch[3]));
    const guestToken = syncPaymentMatch[2];
    if (!order || (guestToken && order.guestAccessToken !== guestToken)) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    if (order.paymentMethod === "PAYPAL" || order.paymentMethod === "MERCADO_PAGO" || order.paymentMethod === "ONLINE") {
      order.paymentStatus = "paid";
      order.status = "paid";
      order.amountPaid = order.total;
      order.paidAt = new Date().toISOString();
    }
    send(res, 200, { applied: true, reason: "mark_paid", paymentStatus: order.paymentStatus });
    return;
  }

  const receiptRoute = path.match(/^\/api\/(?:guest\/orders\/([^/]+)\/([^/]+)|orders\/([^/]+))\/(receipt\.pdf|confirmation)$/);
  if (req.method === "GET" && receiptRoute) {
    const found = orders.find(o => o.id === (receiptRoute[1] || receiptRoute[3]));
    const authorized = found && (receiptRoute[1] ? found.guestAccessToken === receiptRoute[2] : req.headers.authorization === "Bearer local-dev" && (!found.userId || found.userId === localUser.id));
    if (!authorized) { send(res, 404, { error: "Order not found" }); return; }
    const branch = branches.find(b => b.id === found.branchId);
    if (receiptRoute[4] === "confirmation") {
      send(res, 200, { branchName: branch?.name, branchAddress: branch?.address, branchPhone: branch?.phone, notifications: await previewEmailStatus(found.id) }); return;
    }
    const pdf = await buildReceiptPdf(receiptSnapshot(found, branch));
    res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `attachment; filename="${receiptFilename(found)}"`, "cache-control": "private, no-store" });
    res.end(pdf); return;
  }

  const guestOrder = path.match(/^\/api\/guest\/orders\/([^/]+)\/([^/]+)$/);
  if (req.method === "GET" && guestOrder) {
    const found = orders.find((o) => o.id === guestOrder[1]);
    if (!found || found.guestAccessToken !== guestOrder[2]) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    send(res, 200, found);
    return;
  }

  if (req.method === "GET" && path.startsWith("/api/orders/")) {
    if (!requireLocalAuth(req, res)) return;
    const id = path.slice("/api/orders/".length);
    const found = orders.find((o) => o.id === id);
    if (!found) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    send(res, 200, found);
    return;
  }

  if (req.method === "POST" && path === "/api/auth/local-login") {
    readJson(req)
      .then((body) => {
        const identifier = String(body?.identifier || "").trim().toLowerCase();
        const password = String(body?.password || "");
        const user = mockUsers.find(
          (u) =>
            u.password &&
            (u.username?.toLowerCase() === identifier || u.email.toLowerCase() === identifier) &&
            u.password === password,
        );
        if (!user) {
          send(res, 401, { error: "Usuario o contraseña incorrectos." });
          return;
        }
        send(res, 200, {
          token: `local-dev:${user.id}`,
          user: serializeMockUser(user),
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/auth/password-reset/request") {
    readJson(req)
      .then(async (body) => {
        const identifier = String(body?.identifier || "").trim().toLowerCase();
        const message =
          "Si el usuario existe, enviamos un correo con el enlace para restablecer la contraseña.";
        if (!identifier) {
          send(res, 400, { error: "Escribe tu usuario o correo." });
          return;
        }
        const user = mockUsers.find(
          (u) =>
            u.role !== "customer" &&
            (u.username?.toLowerCase() === identifier || u.email.toLowerCase() === identifier),
        );
        if (user) {
          const token = randomBytes(24).toString("hex");
          passwordResetTokens.set(hashMockResetToken(token), {
            userId: user.id,
            expiresAt: Date.now() + 60 * 60 * 1000,
          });
          const origin = process.env.PUBLIC_APP_URL || "http://127.0.0.1:5190";
          const resetUrl = `${origin.replace(/\/$/, "")}/recuperar-contrasena/${token}`;
          await previewPasswordResetEmail(user, resetUrl);
        }
        send(res, 200, { ok: true, message });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/auth/password-reset/confirm") {
    readJson(req)
      .then((body) => {
        const token = String(body?.token || "").trim();
        const password = String(body?.password || "");
        if (!token) {
          send(res, 400, { error: "Enlace inválido." });
          return;
        }
        if (password.trim().length < 8) {
          send(res, 400, { error: "La contraseña debe tener al menos 8 caracteres." });
          return;
        }
        const key = hashMockResetToken(token);
        const row = passwordResetTokens.get(key);
        if (!row || row.expiresAt < Date.now()) {
          send(res, 400, { error: "El enlace caducó o ya se usó. Solicita uno nuevo." });
          return;
        }
        const user = mockUsers.find((u) => u.id === row.userId);
        if (!user || user.role === "customer") {
          send(res, 400, { error: "Usuario no válido." });
          return;
        }
        user.password = password.trim();
        passwordResetTokens.delete(key);
        send(res, 200, { ok: true });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/me") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, {
      id: req.localUser.id,
      email: req.localUser.email,
      username: req.localUser.username ?? null,
      firstName: req.localUser.firstName,
      lastName: req.localUser.lastName,
      phone: req.localUser.phone,
      role: req.localUser.role,
    });
    return;
  }

  if (req.method === "PATCH" && path === "/api/me") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        if (body && Object.prototype.hasOwnProperty.call(body, "firstName")) localUser.firstName = body.firstName;
        if (body && Object.prototype.hasOwnProperty.call(body, "lastName")) localUser.lastName = body.lastName;
        if (body && Object.prototype.hasOwnProperty.call(body, "phone")) localUser.phone = body.phone;
        send(res, 200, { ...localUser });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/me/orders") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, []);
    return;
  }

  if (req.method === "GET" && path === "/api/admin/summary") {
    if (!requireLocalAuth(req, res)) return;
    const todayKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Mexico_City",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const fromKey = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("from") || "")
      ? url.searchParams.get("from")
      : todayKey;
    const toKey = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("to") || "")
      ? url.searchParams.get("to")
      : fromKey;
    const rangeStart = new Date(`${fromKey}T00:00:00-06:00`);
    const nextDay = new Date(`${toKey}T00:00:00-06:00`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const rangeEnd = nextDay;
    const now = new Date();
    const inHour = new Date(now.getTime() + 60 * 60 * 1000);
    const periodOrders = orders.filter((o) => {
      const s = new Date(o.scheduledStart);
      return s >= rangeStart && s < rangeEnd && o.status !== "cancelled";
    });
    const confirmedInPeriod = orders.filter((o) => {
      if (!isMockConfirmedSale(o)) return false;
      const paid = new Date(o.paidAt || o.createdAt || o.scheduledStart);
      return paid >= rangeStart && paid < rangeEnd;
    });
    const confirmedGross = confirmedInPeriod.reduce((sum, o) => sum + mockSaleGross(o), 0);
    send(res, 200, {
      totalProducts: products.length,
      activeProducts: products.length,
      totalBranches: branches.length,
      lowStockProducts: products.reduce(
        (count, product) =>
          count + product.availability.filter((row) => row.alertState === "LOW_STOCK").length,
        0,
      ),
      criticalStockProducts: products.reduce(
        (count, product) =>
          count + product.availability.filter((row) => row.alertState === "CRITICAL_STOCK").length,
        0,
      ),
      outOfStockProducts: products.reduce(
        (count, product) =>
          count + product.availability.filter((row) => row.alertState === "OUT_OF_STOCK" || row.inventory <= 0).length,
        0,
      ),
      ordersToday: periodOrders.length,
      ordersPending: orders.filter((o) => ["pending_payment", "confirmed", "paid", "preparing", "ready"].includes(o.status)).length,
      ordersNextHour: orders.filter((o) => {
        const s = new Date(o.scheduledStart);
        return s >= now && s < inHour && !["cancelled", "completed"].includes(o.status);
      }).length,
      alertsCount: products.reduce(
        (count, product) =>
          count + product.availability.filter((row) => row.alertState && row.alertState !== "NORMAL").length,
        0,
      ),
      salesToday: confirmedGross,
      confirmedSalesToday: confirmedGross,
      confirmedOrdersToday: confirmedInPeriod.length,
      avgTicketToday: confirmedInPeriod.length ? confirmedGross / confirmedInPeriod.length : 0,
      salesDate: fromKey === toKey ? fromKey : `${fromKey}/${toKey}`,
      dateBasis: "paid_at",
      timezone: "America/Mexico_City",
      opportunities: {
        pendingPaymentOrders: orders.filter((o) => o.paymentStatus === "unpaid" && o.status === "pending_payment").length,
        processingOrders: orders.filter((o) => o.paymentStatus === "processing").length,
        reconcileOrders: orders.filter((o) => o.paymentStatus === "partially_paid").length,
        cancelledUnpaidOrders: orders.filter((o) => o.status === "cancelled" && o.paymentStatus !== "paid").length,
        sandboxOrders: orders.filter((o) => String(o.paymentLinkUrl || "").includes("sandbox")).length,
        potentialAmount: orders
          .filter((o) => ["unpaid", "processing", "partially_paid"].includes(o.paymentStatus || "unpaid") && o.status !== "cancelled")
          .reduce((sum, o) => sum + Number(o.total || 0), 0),
      },
      branchSummaries: branches.map((b) => ({
        branchId: b.id,
        branchName: b.name,
        activeProducts: products.length,
        lowStockProducts: b.id === 2 ? 1 : 0,
      })),
    });
    return;
  }

  if (req.method === "GET" && path === "/api/admin/branches") {
    if (!requireLocalAuth(req, res)) return;
    send(
      res,
      200,
      branches.map((b) => ({
        ...b,
        deliveryFee: b.deliveryFee ?? 90,
        taxRate: 0.16,
        timezone: "America/Mexico_City",
      })),
    );
    return;
  }

  function normalizeMockWhatsapp(value) {
    if (value == null || String(value).trim() === "") return null;
    let digits = String(value).replace(/\D/g, "");
    if (!digits) return null;
    if (digits.startsWith("521") && digits.length === 13) digits = `52${digits.slice(3)}`;
    if (digits.length === 10) digits = `52${digits}`;
    if (digits.startsWith("52") && digits.length === 12) return `+${digits}`;
    return null;
  }

  if (req.method === "POST" && path === "/api/admin/branches") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        if (body?.whatsapp != null && String(body.whatsapp).trim() !== "" && !normalizeMockWhatsapp(body.whatsapp)) {
          send(res, 400, { error: "WhatsApp inválido. Usa 10 dígitos o +52 seguido de 10 dígitos (ej. +525512345678)." });
          return;
        }
        const id = Math.max(0, ...branches.map((b) => b.id)) + 1;
        const created = {
          ...branch(id, body.name || `Sucursal ${id}`, body.slug || `sucursal-${id}`, body.shortName || body.name || `S${id}`, body.neighborhood || "Centro"),
          ...body,
          id,
          whatsapp: body.whatsapp !== undefined ? normalizeMockWhatsapp(body.whatsapp) : "+525550000000",
          branchCode: (body.branchCode || `B${id}`).toUpperCase(),
          status: body.status || "inactive",
          active: (body.status || "inactive") === "active",
          ordersToday: 0,
          alertsOpen: 0,
        };
        created.address = buildMockFormattedAddress({
          street: created.street,
          externalNumber: created.externalNumber,
          internalNumber: created.internalNumber,
          neighborhood: created.neighborhood,
          borough: created.borough,
          city: created.city,
          state: created.state,
          postalCode: created.postalCode,
          country: created.country,
          address: body.address,
        });
        branches.push(created);
        send(res, 201, created);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/admin/branches/export") {
    if (!requireLocalAuth(req, res)) return;
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
    res.end("branch_code,name,address,city,state,zip,phone,email,whatsapp,reservation_url,maps_url,active,status\n");
    return;
  }

  const adminBranchMatch = path.match(/^\/api\/admin\/branches\/(\d+)$/);
  if (adminBranchMatch) {
    if (!requireLocalAuth(req, res)) return;
    const id = Number(adminBranchMatch[1]);
    const idx = branches.findIndex((b) => b.id === id);
    if (idx < 0) {
      send(res, 404, { error: "Branch not found" });
      return;
    }
    if (req.method === "GET") {
      const b = branches[idx];
      const branchOrders = orders.filter((o) => o.branchId === id);
      send(res, 200, {
        branch: {
          ...b,
          deliveryFee: b.deliveryFee ?? 90,
          taxRate: 0.16,
          timezone: "America/Mexico_City",
          managerName: b.managerName || b.primaryResponsible?.name || null,
          managerEmail: b.managerEmail || b.primaryResponsible?.email || null,
          managerPhone: b.managerPhone || null,
          notificationPreferences: b.notificationPreferences || { email: true, inApp: true },
        },
        general: b,
        contact: {
          phone: b.phone,
          email: b.email,
          whatsapp: b.whatsapp,
          whatsappUrl: b.whatsapp ? `https://wa.me/${String(b.whatsapp).replace(/\D/g, "")}` : null,
        },
        hours: b.hours,
        specialHours: b.specialHours || [],
        links: b.links || [],
        images: b.images || [],
        notificationSettings: b.notificationPreferences || { email: true, inApp: true },
        products: products.map((p) => ({
          product: p,
          configuration: { branchId: id, productId: p.id, available: true, inventory: 20 },
        })),
        inventory: products.map((p) => ({
          product: p,
          configuration: {
            branchId: id,
            productId: p.id,
            available: true,
            inventory: p.id === 2 && id === 2 ? 2 : 20,
            minStock: 5,
          },
        })),
        orders: branchOrders,
        alerts: id === 2
          ? [{ alert: { id: 1, state: "LOW_STOCK", stock: 2, minStock: 5 }, product: products[1] }]
          : [],
        team: teamForBranch(id),
        audit: [],
        futureOrdersCount: 0,
        summary: {
          ordersToday: b.ordersToday || 0,
          salesToday: branchOrders.filter(isMockConfirmedSale).reduce((sum, o) => sum + mockSaleGross(o), 0),
          dateBasis: "paid_at",
          alertsOpen: b.alertsOpen || 0,
          outOfStock: 0,
          lowStockProducts: products
            .filter((p) => p.availability.some((a) => a.branchId === id && a.alertState && a.alertState !== "NORMAL"))
            .map((p) => p.name),
          upcoming: branchOrders.slice(0, 3).map((o) => ({
            id: o.id,
            orderNumber: o.orderNumber,
            scheduledStart: o.scheduledStart,
            status: o.status,
            total: o.total,
          })),
        },
      });
      return;
    }
    if (req.method === "PATCH") {
      readJson(req)
        .then((body) => {
          if (body?.whatsapp != null && String(body.whatsapp).trim() !== "" && !normalizeMockWhatsapp(body.whatsapp)) {
            send(res, 400, { error: "WhatsApp inválido. Usa 10 dígitos o +52 seguido de 10 dígitos (ej. +525512345678)." });
            return;
          }
          const prev = branches[idx];
          const next = Object.assign(prev, {
            ...body,
            id,
            ...(body.whatsapp !== undefined
              ? { whatsapp: normalizeMockWhatsapp(body.whatsapp) }
              : {}),
            active: (body.status ?? prev.status) === "active",
          });
          const hasStructured =
            body.street !== undefined ||
            body.externalNumber !== undefined ||
            body.internalNumber !== undefined ||
            body.neighborhood !== undefined ||
            body.borough !== undefined ||
            body.city !== undefined ||
            body.state !== undefined ||
            body.postalCode !== undefined ||
            body.country !== undefined;
          if (hasStructured) {
            next.address = buildMockFormattedAddress({
              street: next.street,
              externalNumber: next.externalNumber,
              internalNumber: next.internalNumber,
              neighborhood: next.neighborhood,
              borough: next.borough,
              city: next.city,
              state: next.state,
              postalCode: next.postalCode,
              country: next.country,
              address: body.address ?? prev.address,
            });
          }
          branches[idx] = next;
          send(res, 200, next);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
    if (req.method === "DELETE") {
      send(res, 409, { error: "La sucursal tiene historial operativo. Usa Archivar." });
      return;
    }
  }

  if (req.method === "GET" && path === "/api/admin/products") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, products);
    return;
  }

  if (req.method === "POST" && path === "/api/admin/products") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const primary = categories.find((item) => item.id === (body.primaryCategoryId ?? body.categoryId)) ?? categories[0];
        const created = {
          id: nextProductId++,
          sku: body.sku,
          name: body.name,
          slug: body.slug,
          shortDescription: body.shortDescription ?? "",
          description: body.description ?? body.shortDescription ?? "",
          price: body.price,
          salePrice: body.salePrice ?? null,
          categoryName: primary.name,
          categorySlug: primary.slug,
          categories: (body.categoryIds?.length ? body.categoryIds : [primary.id]).map((id, index) => {
            const category = categories.find((item) => item.id === id) ?? primary;
            return {
              id: category.id,
              name: category.name,
              slug: category.slug,
              isPrimary: id === (body.primaryCategoryId ?? primary.id) || index === 0,
            };
          }),
          tags: body.tags ?? [],
          crossSellProductIds: body.crossSellProductIds ?? [],
          imageUrl: body.imageUrl ?? null,
          gallery: body.gallery ?? [],
          featured: Boolean(body.featured),
          seasonal: Boolean(body.seasonal),
          minimumLeadTimeHours: body.minimumLeadTimeHours ?? 0,
          status: body.status ?? "draft",
          availability: applyBranchConfigurations(
            { availability: [], price: body.price },
            body.branchConfigurations ?? [],
          ),
        };
        products.push(created);
        send(res, 201, toAdminProductDetail(created));
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const productPromosMatch = path.match(/^\/api\/admin\/products\/(\d+)\/promotions$/);
  if (productPromosMatch) {
    if (!requireLocalAuth(req, res)) return;
    const productId = Number(productPromosMatch[1]);
    const product = products.find((item) => item.id === productId);
    if (!product) {
      send(res, 404, { error: "Product not found" });
      return;
    }
    if (req.method === "GET") {
      send(res, 200, promotionsByProduct.get(productId) ?? []);
      return;
    }
    if (req.method === "POST") {
      readJson(req)
        .then((body) => {
          const list = promotionsByProduct.get(productId) ?? [];
          const created = {
            id: nextPromotionId++,
            name: body.name,
            type: body.type,
            value: body.value,
            startsAt: body.startsAt,
            endsAt: body.endsAt,
            status: "scheduled",
            finalPrice: body.type === "percentage"
              ? Math.round(product.price * (1 - body.value / 100) * 100) / 100
              : body.type === "fixed"
                ? body.value
                : Math.max(0, product.price - body.value),
            savings: 0,
            branchIds: body.branchIds ?? [],
            createdAt: new Date().toISOString(),
            createdBy: "user_local_dev_admin",
            cancelledAt: null,
            cancelledBy: null,
          };
          created.savings = Math.max(0, product.price - created.finalPrice);
          list.unshift(created);
          promotionsByProduct.set(productId, list);
          send(res, 201, created);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  const productPromoItemMatch = path.match(/^\/api\/admin\/products\/(\d+)\/promotions\/(\d+)$/);
  if (productPromoItemMatch && req.method === "PATCH") {
    if (!requireLocalAuth(req, res)) return;
    const productId = Number(productPromoItemMatch[1]);
    const promotionId = Number(productPromoItemMatch[2]);
    const list = promotionsByProduct.get(productId) ?? [];
    const index = list.findIndex((item) => item.id === promotionId);
    if (index < 0) {
      send(res, 404, { error: "Promotion not found" });
      return;
    }
    readJson(req)
      .then((body) => {
        list[index] = { ...list[index], ...body, id: promotionId };
        promotionsByProduct.set(productId, list);
        send(res, 200, list[index]);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const productPromoCancelMatch = path.match(/^\/api\/admin\/products\/(\d+)\/promotions\/(\d+)\/cancel$/);
  if (productPromoCancelMatch && req.method === "POST") {
    if (!requireLocalAuth(req, res)) return;
    const productId = Number(productPromoCancelMatch[1]);
    const promotionId = Number(productPromoCancelMatch[2]);
    const list = promotionsByProduct.get(productId) ?? [];
    const index = list.findIndex((item) => item.id === promotionId);
    if (index < 0) {
      send(res, 404, { error: "Promotion not found" });
      return;
    }
    list[index] = {
      ...list[index],
      status: "cancelled",
      cancelledAt: new Date().toISOString(),
      cancelledBy: "user_local_dev_admin",
    };
    send(res, 200, list[index]);
    return;
  }

  const adminProductMatch = path.match(/^\/api\/admin\/products\/(\d+)$/);
  if (adminProductMatch) {
    if (!requireLocalAuth(req, res)) return;
    const productId = Number(adminProductMatch[1]);
    const index = products.findIndex((item) => item.id === productId);
    if (index < 0) {
      send(res, 404, { error: "Producto no encontrado" });
      return;
    }
    if (req.method === "GET") {
      send(res, 200, toAdminProductDetail(products[index]));
      return;
    }
    if (req.method === "PATCH") {
      readJson(req)
        .then((body) => {
          const previous = products[index];
          const next = {
            ...previous,
            ...body,
            id: productId,
            availability: applyBranchConfigurations(previous, body.branchConfigurations),
          };
          if (body.primaryCategoryId || body.categoryId) {
            const primary = categories.find((item) => item.id === (body.primaryCategoryId ?? body.categoryId));
            if (primary) {
              next.categoryName = primary.name;
              next.categorySlug = primary.slug;
            }
          }
          products[index] = next;
          send(res, 200, toAdminProductDetail(next));
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  if (req.method === "GET" && path === "/api/admin/orders") {
    if (!requireLocalAuth(req, res)) return;
    const status = url.searchParams.get("status");
    const branchId = url.searchParams.get("branchId");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const fulfillmentMethod = url.searchParams.get("fulfillmentMethod");
    let rows = orders.map(toOrderSummary);
    if (status) rows = rows.filter((o) => o.status === status);
    if (branchId) rows = rows.filter((o) => o.branchId === Number(branchId));
    if (fulfillmentMethod) rows = rows.filter((o) => o.fulfillmentMethod === fulfillmentMethod);
    if (from) rows = rows.filter((o) => new Date(o.scheduledStart) >= new Date(from));
    if (to) rows = rows.filter((o) => new Date(o.scheduledStart) < new Date(to));
    send(res, 200, rows);
    return;
  }

  if (req.method === "POST" && path === "/api/admin/orders/preview") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const lines = (body?.lines || []).map((line) => ({
          productId: line.productId ?? null,
          variantId: line.variantId ?? null,
          sku: line.manualLineItem ? "MANUAL" : "SKU",
          name: line.description || `Producto ${line.productId}`,
          variantLabel: null,
          quantity: line.quantity || 1,
          listUnitPrice: line.unitPrice || 100,
          unitPrice: line.unitPrice || 100,
          lineTotal: (line.unitPrice || 100) * (line.quantity || 1),
          promotionDiscount: 0,
          manualLineItem: Boolean(line.manualLineItem),
          available: true,
          inventory: 10,
          reason: null,
        }));
        const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
        send(res, 200, {
          lines,
          subtotal,
          promotionDiscountTotal: 0,
          discountAmount: 0,
          discountPercent: null,
          couponCode: null,
          couponDiscount: 0,
          deliveryFee: body?.fulfillmentMethod === "delivery" ? 80 : 0,
          total: subtotal + (body?.fulfillmentMethod === "delivery" ? 80 : 0),
          errors: [],
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/orders") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const id = `ord_manual_${Date.now()}`;
        const items = (body?.lines || []).map((line, idx) => ({
          id: idx + 1,
          productId: line.productId ?? null,
          variantId: line.variantId ?? null,
          sku: line.manualLineItem ? "MANUAL" : "SKU",
          name: line.description || `Producto ${line.productId}`,
          variantLabel: null,
          quantity: line.quantity || 1,
          unitPrice: line.unitPrice || 100,
          lineTotal: (line.unitPrice || 100) * (line.quantity || 1),
          manualLineItem: Boolean(line.manualLineItem),
        }));
        const subtotal = items.reduce((s, l) => s + l.lineTotal, 0);
        const order = {
          id,
          orderNumber: `M-MOCK${String(orders.length + 1).padStart(3, "0")}`,
          guestAccessToken: "mock-token",
          orderSource: body?.orderSource || "PHONE",
          status: body?.paymentMethod === "CASH_ON_PICKUP"
            ? "confirmed"
            : body?.markPaid ? "paid" : "pending_payment",
          paymentStatus: body?.markPaid ? "paid" : "unpaid",
          paymentMethod: body?.paymentMethod || "PENDING",
          amountPaid: body?.markPaid ? subtotal : 0,
          fulfillmentMethod: body?.fulfillmentMethod || "pickup",
          scheduledStart: body?.scheduledStart || new Date().toISOString(),
          scheduledEnd: body?.scheduledStart || new Date().toISOString(),
          customerEmail: body?.customerEmail,
          customerName: body?.customerName,
          customerPhone: body?.customerPhone,
          deliveryAddress: body?.deliveryAddress ?? null,
          customerNotes: body?.customerNotes ?? null,
          productionNotes: body?.productionNotes ?? null,
          internalNotes: body?.internalNotes ?? null,
          subtotal,
          promotionDiscountTotal: 0,
          discountAmount: 0,
          deliveryFee: 0,
          total: subtotal,
          branchId: body?.branchId,
          branchName: branches.find((b) => b.id === body?.branchId)?.name,
          items,
          createdAt: new Date().toISOString(),
          audit: [
            {
              id: 1,
              action: "CREATED_MANUAL",
              reason: null,
              actorUserId: "user_admin",
              actorName: "Admin",
              createdAt: new Date().toISOString(),
              payload: null,
            },
          ],
        };
        orders.unshift(order);
        send(res, 201, order);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/admin/customers/search") {
    if (!requireLocalAuth(req, res)) return;
    const q = (url.searchParams.get("q") || "").toLowerCase();
    const hits = orders
      .filter((o) =>
        String(o.customerName || "").toLowerCase().includes(q) ||
        String(o.customerEmail || "").toLowerCase().includes(q) ||
        String(o.customerPhone || "").includes(q),
      )
      .slice(0, 8)
      .map((o) => ({
        userId: null,
        name: o.customerName,
        email: o.customerEmail,
        phone: o.customerPhone,
        orderCount: 1,
        lastOrderAt: o.createdAt,
      }));
    send(res, 200, hits);
    return;
  }

  if (req.method === "GET" && path === "/api/admin/payment-methods") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, paymentMethodConfigs);
    return;
  }

  const paymentMethodMatch = path.match(/^\/api\/admin\/payment-methods\/([^/]+)$/);
  if (paymentMethodMatch && req.method === "PATCH") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const code = decodeURIComponent(paymentMethodMatch[1]);
        const current = paymentMethodConfigs.find((row) => row.code === code);
        if (!current) {
          send(res, 404, { error: "Payment method not found" });
          return;
        }
        if (code === "CASH_ON_PICKUP" && body?.allowDelivery === true) {
          send(res, 400, { error: "Cash on pickup cannot be enabled for delivery", code: "DELIVERY_NOT_ALLOWED" });
          return;
        }
        Object.assign(current, body, code === "CASH_ON_PICKUP" ? { allowDelivery: false } : {});
        send(res, 200, current);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const providerMatch = path.match(/^\/api\/admin\/payment-providers\/([^/]+)$/);
  if (providerMatch) {
    if (!requireLocalAuth(req, res)) return;
    const provider = decodeURIComponent(providerMatch[1]).toUpperCase();
    const row = paymentProviders[provider];
    if (!row) {
      send(res, 404, { error: "Unknown provider" });
      return;
    }
    if (req.method === "GET") {
      send(res, 200, overlayProviderResponse(row));
      return;
    }
    if (req.method === "PUT") {
      readJson(req)
        .then((body) => {
          row.sandbox = body?.sandbox ?? row.sandbox;
          if (body?.publicKey) {
            row.publicKey = body.publicKey;
            row.publicKeyMasked = `${String(body.publicKey).slice(0, 4)}••••`;
          }
          if (body?.accessToken) {
            row.accessToken = body.accessToken;
            row.accessTokenConfigured = true;
          }
          if (body?.webhookSecret) {
            row.webhookSecret = body.webhookSecret;
            row.webhookSecretConfigured = true;
          }
          row.configured = provider === "PAYPAL"
            ? Boolean(row.publicKey && row.accessToken)
            : Boolean(row.accessToken);
          if (row.configured) {
            for (const method of paymentMethodConfigs) {
              if (method.provider === provider) method.configurationStatus = "configured";
            }
          }
          send(res, 200, overlayProviderResponse(row));
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  if (req.method === "GET" && path === "/api/menus") {
    send(res, 200, { menus: readMenuCatalog() });
    return;
  }

  if (!globalThis.__mallorcaCarouselSlides) {
    globalThis.__mallorcaCarouselSlides = [];
    globalThis.__mallorcaCarouselNextId = 1;
  }
  const carouselMeta = (s) => ({
    id: s.id,
    alt: s.alt,
    fileName: s.fileName,
    contentType: s.contentType,
    sortOrder: s.sortOrder,
    createdAt: s.createdAt,
    src: `/api/carousel/${s.id}/image?v=${encodeURIComponent(s.createdAt)}`,
  });

  if (req.method === "GET" && (path === "/api/carousel" || path === "/api/admin/carousel")) {
    const sorted = [...globalThis.__mallorcaCarouselSlides].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    send(res, 200, { slides: sorted.map(carouselMeta) });
    return;
  }

  const carouselImageMatch = path.match(/^\/api\/carousel\/(\d+)\/image$/);
  if (req.method === "GET" && carouselImageMatch) {
    const id = Number(carouselImageMatch[1]);
    const found = globalThis.__mallorcaCarouselSlides.find((s) => s.id === id);
    if (!found) {
      send(res, 404, { error: "Imagen no encontrada" });
      return;
    }
    res.writeHead(200, {
      "content-type": found.contentType,
      "content-length": found.data.length,
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
    });
    res.end(found.data);
    return;
  }

  if (req.method === "POST" && path === "/api/admin/carousel") {
    const body = await readJson(req);
    const contentType = String(body?.contentType || "image/webp").toLowerCase();
    const cleanB64 = String(body?.dataBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
    const data = Buffer.from(cleanB64, "base64");
    if (!data.length || data.length > 6 * 1024 * 1024) {
      send(res, 400, { error: "Imagen inválida o supera 6 MB." });
      return;
    }
    const id = globalThis.__mallorcaCarouselNextId++;
    const slide = {
      id,
      alt: String(body?.alt || "Pastelería Mallorca").trim(),
      fileName: String(body?.fileName || `slide-${id}.webp`),
      contentType,
      data,
      sortOrder: globalThis.__mallorcaCarouselSlides.length,
      createdAt: new Date().toISOString(),
    };
    globalThis.__mallorcaCarouselSlides.push(slide);
    send(res, 201, { slide: carouselMeta(slide) });
    return;
  }

  if (req.method === "PATCH" && path === "/api/admin/carousel/reorder") {
    const body = await readJson(req);
    const ids = Array.isArray(body?.ids) ? body.ids.map(Number) : [];
    ids.forEach((id, idx) => {
      const found = globalThis.__mallorcaCarouselSlides.find((s) => s.id === id);
      if (found) found.sortOrder = idx;
    });
    const sorted = [...globalThis.__mallorcaCarouselSlides].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    send(res, 200, { slides: sorted.map(carouselMeta) });
    return;
  }

  const adminCarouselMatch = path.match(/^\/api\/admin\/carousel\/(\d+)$/);
  if (adminCarouselMatch && req.method === "PATCH") {
    const id = Number(adminCarouselMatch[1]);
    const body = await readJson(req);
    const found = globalThis.__mallorcaCarouselSlides.find((s) => s.id === id);
    if (!found) {
      send(res, 404, { error: "Foto no encontrada" });
      return;
    }
    found.alt = String(body?.alt || "Pastelería Mallorca").trim();
    send(res, 200, { slide: carouselMeta(found) });
    return;
  }

  if (adminCarouselMatch && req.method === "DELETE") {
    const id = Number(adminCarouselMatch[1]);
    const idx = globalThis.__mallorcaCarouselSlides.findIndex((s) => s.id === id);
    if (idx === -1) {
      send(res, 404, { error: "Foto no encontrada" });
      return;
    }
    globalThis.__mallorcaCarouselSlides.splice(idx, 1);
    send(res, 200, { ok: true });
    return;
  }

  const menuFileMatch = path.match(/^\/api\/menus\/([^/]+)\/file$/);
  if (req.method === "GET" && menuFileMatch) {
    const parsed = parseMenuKey(decodeURIComponent(menuFileMatch[1]));
    const stored = parsed && readMenuFile(parsed);
    if (!stored) {
      send(res, 404, { error: "Menú no encontrado" });
      return;
    }
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": pdfContentDisposition(stored.meta.fileName),
      "content-length": stored.data.length,
      "cache-control": "no-cache",
      "access-control-allow-origin": "*",
    });
    res.end(stored.data);
    return;
  }

  if (req.method === "GET" && path === "/api/admin/menus") {
    send(res, 200, { menus: readMenuCatalog() });
    return;
  }

  const adminMenuMatch = path.match(/^\/api\/admin\/menus\/([^/]+)$/);
  if (adminMenuMatch && (req.method === "PUT" || req.method === "DELETE")) {
    const parsed = parseMenuKey(decodeURIComponent(adminMenuMatch[1]));
    if (!parsed) {
      send(res, 404, { error: "Menú no válido." });
      return;
    }
    if (!canEditMockMenu(req, parsed)) {
      send(res, 403, {
        error: parsed.scope === "global"
          ? "Solo operación global puede cambiar el menú de toda la tienda."
          : "No puedes editar el menú de esta sucursal.",
      });
      return;
    }
    if (parsed.scope === "branch" && !branches.some((branch) => branch.id === parsed.branchId)) {
      send(res, 404, { error: "Sucursal no encontrada." });
      return;
    }
    if (req.method === "DELETE") {
      deleteMenu(parsed);
      send(res, 200, { menus: readMenuCatalog() });
      return;
    }
    readRaw(req)
      .then((data) => {
        if (!isPdfBuffer(data)) {
          send(res, 400, { error: "Sube un archivo PDF de hasta 8 MB." });
          return;
        }
        writeMenu(parsed, url.searchParams.get("fileName") || "menu.pdf", data);
        send(res, 200, { menus: readMenuCatalog() });
      })
      .catch(() => send(res, 400, { error: "No se pudo leer el archivo." }));
    return;
  }

  if (req.method === "GET" && path === "/api/admin/mailboxes") {
    send(res, 200, mailboxCatalog());
    return;
  }

  const mailboxMatch = path.match(/^\/api\/admin\/mailboxes\/([^/]+)$/);
  if (mailboxMatch && req.method === "PUT") {
    const role = decodeURIComponent(mailboxMatch[1]);
    if (!isMailboxRole(role)) {
      send(res, 404, { error: "Unknown mailbox" });
      return;
    }
    readJson(req)
      .then((body) => {
        const parsed = parseMailboxUpdate(body);
        if (!parsed.ok) {
          send(res, 400, { error: parsed.error });
          return;
        }
        const existing = storedMailboxes.get(role) || { role };
        storedMailboxes.set(role, {
          role,
          address: parsed.data.address,
          displayName: parsed.data.displayName,
          smtpUser: parsed.data.smtpUser,
          smtpHost: parsed.data.smtpHost,
          smtpPort: parsed.data.smtpPort,
          smtpSecure: parsed.data.smtpSecure,
          passwordEncrypted: parsed.data.password
            ? encryptMailboxSecret(parsed.data.password)
            : existing.passwordEncrypted || null,
          recipientAddress:
            parsed.data.recipientAddress !== undefined
              ? (() => {
                  const next = String(parsed.data.recipientAddress || "").trim();
                  if (next.includes("@")) return next;
                  return role === "branch" || role === "stock"
                    ? existing.recipientAddress ?? null
                    : parsed.data.recipientAddress;
                })()
              : existing.recipientAddress ?? null,
          includeBranchResponsible:
            parsed.data.includeBranchResponsible !== undefined
              ? parsed.data.includeBranchResponsible
              : existing.includeBranchResponsible ?? true,
          notifyGeneralEmail:
            parsed.data.notifyGeneralEmail !== undefined
              ? parsed.data.notifyGeneralEmail
              : existing.notifyGeneralEmail ?? true,
        });
        send(res, 200, mailboxCatalog());
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const orderPaymentMatch = path.match(/^\/api\/admin\/orders\/([^/]+)\/payment$/);
  if (orderPaymentMatch && req.method === "POST") {
    if (!requireLocalAuth(req, res)) return;
    const order = orders.find((o) => o.id === orderPaymentMatch[1]);
    if (!order) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    readJson(req)
      .then((body) => {
        if (order.paymentStatus === "paid") {
          send(res, 409, { error: "Payment already recorded", code: "PAYMENT_ALREADY_RECORDED" });
          return;
        }
        const amountPaid = body?.amountPaid ?? order.total;
        order.paymentStatus = amountPaid < order.total ? "partially_paid" : "paid";
        order.amountPaid = amountPaid;
        order.paymentMethod = body?.paymentMethod || order.paymentMethod;
        order.paymentNote = body?.paymentNote ?? null;
        order.paidAt = new Date().toISOString();
        order.audit = [
          ...(order.audit || []),
          {
            id: Date.now(),
            action: "PAYMENT_RECORDED",
            reason: body?.paymentNote || null,
            actorUserId: "user_admin",
            actorName: "Admin",
            createdAt: order.paidAt,
            payload: { amountPaid, method: order.paymentMethod },
          },
        ];
        send(res, 200, order);
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const paymentLinkMatch = path.match(/^\/api\/admin\/orders\/([^/]+)\/payment-link(?:\/(send|copy))?$/);
  if (paymentLinkMatch) {
    if (!requireLocalAuth(req, res)) return;
    const order = orders.find((o) => o.id === paymentLinkMatch[1]);
    if (!order) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    const action = paymentLinkMatch[2] || null;
    const unpaid =
      order.paymentStatus !== "paid" &&
      order.paymentStatus !== "cancelled" &&
      order.status !== "cancelled";
    const allow = Boolean(unpaid && order.paymentMethod === "PAYPAL");
    if (!order._paymentLink) {
      const seed = Buffer.from(`mock-${order.id}`).toString("hex");
      order._paymentLink = {
        tokenId: 9000 + Math.floor(Math.random() * 1000),
        token: (seed + "a".repeat(48)).slice(0, 48),
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        notifications: [],
      };
    }
    const link = order._paymentLink;
    const pendingAmount = Math.max(0, Number(order.total) - Number(order.amountPaid || 0));
    const preview = {
      allowSend: allow,
      allowCopy: allow,
      code: allow ? "eligible" : order.paymentStatus === "paid" ? "paid" : unpaid ? "live_not_ready" : "cancelled",
      message: allow
        ? "Listo para enviar un enlace de recuperación PayPal Live."
        : order.paymentStatus === "paid"
          ? "Este pedido ya está pagado."
          : unpaid
            ? "PayPal Live no está listo. No se puede enviar el enlace."
            : "El pedido está cancelado.",
      reuseSandboxLink: false,
      productionLiveReady: allow,
      productionBlockReason: allow ? null : "MOCK_LIVE_REQUIRED",
      provider: "PAYPAL",
      environment: allow ? "live" : "sandbox",
      orderId: order.id,
      orderNumber: order.orderNumber,
      total: order.total,
      pendingAmount,
      currency: "MXN",
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      lastUpdatedAt: order.updatedAt || order.createdAt || null,
      reconciliation: null,
      sandboxHistorical: Boolean(order.paymentLinkIsSandbox),
      activeLinkExpiresAt: allow ? link.expiresAt : null,
      customerEmail: order.customerEmail,
      branchName: order.branchName || null,
      lastNotification: [...link.notifications].reverse().find((n) => n.type === "manual_email" || n.type === "auto_email") || null,
      preview: {
        subject: `Completa el pago de tu pedido ${order.orderNumber} | Mallorca`,
        html: `<div style="font-family:Arial,sans-serif;color:#362521"><h1 style="color:#713645">MALLORCA</h1><p>Completar mi pago</p><p>https://pasteleria-mallorca.mx/pagar/${link.token}</p></div>`,
        text: `Completar mi pago\nhttps://pasteleria-mallorca.mx/pagar/${link.token}`,
      },
      history: link.notifications.map((n) => ({
        tokenId: link.tokenId,
        createdAt: n.at,
        recipientEmail: n.recipient,
        result: n.status === "accepted" ? "sent" : "failed",
        type: n.type,
      })),
    };
    if (req.method === "GET" && !action) {
      send(res, 200, preview);
      return;
    }
    if (!allow) {
      send(res, unpaid ? 503 : 409, { error: preview.message, code: String(preview.code).toUpperCase() });
      return;
    }
    if (req.method === "POST" && action === "copy") {
      link.notifications.push({
        at: new Date().toISOString(),
        status: "accepted",
        recipient: null,
        type: "copied",
      });
      send(res, 200, {
        url: `https://pasteleria-mallorca.mx/pagar/${link.token}`,
        expiresAt: link.expiresAt,
        tokenId: link.tokenId,
        reused: true,
      });
      return;
    }
    if (req.method === "POST" && action === "send") {
      readJson(req)
        .then((body) => {
          const recipient = String(body?.recipient || order.customerEmail || "").trim().toLowerCase();
          link.notifications.push({
            at: new Date().toISOString(),
            status: "accepted",
            recipient,
            type: "manual_email",
          });
          send(res, 200, {
            orderId: order.id,
            tokenId: link.tokenId,
            recipient,
            expiresAt: link.expiresAt,
          });
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
    send(res, 409, {
      error: "Confirma el envío del correo desde el detalle del pedido.",
      code: "PAYMENT_LINK_CONFIRM_REQUIRED",
    });
    return;
  }

  const payTokenMatch = path.match(/^\/api\/pay\/([^/]+)(?:\/(checkout|sync))?$/);
  if (payTokenMatch) {
    send(res, 404, { error: "El enlace no es válido.", code: "PAYMENT_LINK_NOT_FOUND" });
    return;
  }

  const orderMatch = path.match(/^\/api\/admin\/orders\/([^/]+)$/);
  if (orderMatch) {
    if (!requireLocalAuth(req, res)) return;
    const order = orders.find((o) => o.id === orderMatch[1]);
    if (!order) {
      send(res, 404, { error: "Order not found" });
      return;
    }
    if (req.method === "GET") {
      send(res, 200, order);
      return;
    }
    if (req.method === "PATCH") {
      readJson(req)
        .then((body) => {
          const noteKeys = ["customerNotes", "productionNotes", "internalNotes"];
          const notesChanged = noteKeys.some((key) => body?.[key] !== undefined && (body[key] || null) !== (order[key] || null));
          for (const key of noteKeys) {
            if (body?.[key] !== undefined) order[key] = body[key] || null;
          }
          if (notesChanged) {
            order.audit = [
              ...(order.audit || []),
              {
                id: Date.now(),
                action: "NOTE_UPDATED",
                reason: null,
                actorUserId: "user_admin",
                actorName: "Admin",
                createdAt: new Date().toISOString(),
                payload: null,
              },
            ];
          }
          const next = body?.status;
          if (next == null || next === "") {
            send(res, 200, order);
            return;
          }
          if (!ORDER_STATUSES.has(next)) {
            send(res, 409, { error: "Invalid status transition" });
            return;
          }
          if (next === "completed" && order.paymentStatus !== "paid" && !body?.confirmUnpaidComplete) {
            const collectCash = ["CASH", "CASH_ON_PICKUP", "TERMINAL"].includes(order.paymentMethod);
            if (!collectCash) {
              send(res, 409, { error: "Order is still unpaid", code: "UNPAID_ON_COMPLETE" });
              return;
            }
            order.paymentStatus = "paid";
            order.amountPaid = order.total;
            order.paidAt = new Date().toISOString();
          }
          order.status = next;
          if (next === "paid") order.paymentStatus = "paid";
          if (next === "cancelled" && order.paymentStatus === "unpaid") order.paymentStatus = "cancelled";
          order.audit = [
            ...(order.audit || []),
            {
              id: Date.now(),
              action: next === "cancelled" ? "CANCELLED" : "STATUS_CHANGED",
              reason: body?.cancelReason || null,
              actorUserId: "user_admin",
              actorName: "Admin",
              createdAt: new Date().toISOString(),
              payload: { status: next },
            },
          ];
          send(res, 200, order);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  const branchActionMatch = path.match(/^\/api\/admin\/branches\/(\d+)\/(deactivate|archive|duplicate|audit)$/);
  if (branchActionMatch) {
    if (!requireLocalAuth(req, res)) return;
    const branchId = Number(branchActionMatch[1]);
    const action = branchActionMatch[2];
    const branchIdx = branches.findIndex((b) => b.id === branchId);
    const source = branches[branchIdx];
    if (!source) {
      send(res, 404, { error: "Branch not found" });
      return;
    }
    if (action === "audit" && req.method === "GET") {
      send(res, 200, [
        {
          id: 1,
          branchId,
          action: "branch_updated",
          actionLabel: "Sucursal actualizada",
          actorUserId: "user_local_dev_admin",
          actorName: "Admin Local",
          actorEmail: "admin@local.dev",
          createdAt: new Date(Date.now() - 3600_000).toISOString(),
          before: { phone: "5550000000", status: "active" },
          after: { phone: source.phone || "5511111111", status: source.status || "active" },
          changes: [
            `Teléfono: 5550000000 → ${source.phone || "5511111111"}`,
          ],
        },
        {
          id: 2,
          branchId,
          action: "user_assigned",
          actionLabel: "Usuario asignado",
          actorUserId: "user_local_dev_admin",
          actorName: "Admin Local",
          actorEmail: "admin@local.dev",
          createdAt: new Date(Date.now() - 86400_000).toISOString(),
          before: null,
          after: { role: "manager", isPrimary: true },
          changes: ["Rol: manager", "Responsable principal: sí"],
        },
        {
          id: 3,
          branchId,
          action: "branch_created",
          actionLabel: "Sucursal creada",
          actorUserId: "user_local_dev_admin",
          actorName: "Admin Local",
          actorEmail: "admin@local.dev",
          createdAt: new Date(Date.now() - 7 * 86400_000).toISOString(),
          before: null,
          after: { name: source.name, code: source.branchCode },
          changes: [`Nombre: ${source.name}`, `Código: ${source.branchCode || "—"}`],
        },
      ]);
      return;
    }
    if (action === "deactivate" && req.method === "POST") {
      branches[branchIdx] = { ...source, status: "inactive", active: false };
      send(res, 200, branches[branchIdx]);
      return;
    }
    if (action === "archive" && req.method === "POST") {
      branches[branchIdx] = { ...source, status: "archived", active: false };
      send(res, 200, branches[branchIdx]);
      return;
    }
    if (action === "duplicate" && req.method === "POST") {
      readJson(req)
        .then((body) => {
          const id = Math.max(0, ...branches.map((b) => b.id)) + 1;
          const created = {
            ...source,
            id,
            name: body.name,
            branchCode: String(body.branchCode || `B${id}`).toUpperCase(),
            slug: body.slug || `sucursal-${id}`,
            shortName: body.shortName || body.name,
            status: "inactive",
            active: false,
            ordersToday: 0,
            alertsOpen: 0,
          };
          branches.push(created);
          send(res, 201, created);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  if (req.method === "GET" && path === "/api/admin/inventory/alerts") {
    if (!requireLocalAuth(req, res)) return;
    const status = url.searchParams.get("status") || "OPEN";
    const alerts = [];
    let alertId = 1;
    for (const product of products) {
      for (const row of product.availability) {
        if (!row.alertState || row.alertState === "NORMAL") continue;
        alerts.push({
          alert: {
            id: alertId++,
            type: row.alertState,
            status: "OPEN",
            source: "AUTO",
            priority: row.alertState === "OUT_OF_STOCK" || row.alertState === "CRITICAL_STOCK" ? "HIGH" : "MEDIUM",
            currentStock: row.inventory,
            minStock: row.minStock,
            createdAt: new Date().toISOString(),
          },
          branch: branches.find((item) => item.id === row.branchId),
          product,
        });
      }
    }
    send(res, 200, status === "all" ? alerts : alerts.filter((row) => row.alert.status === status));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/inventory/alerts") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        send(res, 201, {
          alert: {
            id: Date.now(),
            ...body,
            source: "MANUAL",
            status: "OPEN",
            createdAt: new Date().toISOString(),
          },
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "PATCH" && path.startsWith("/api/admin/inventory/alerts/")) {
    if (!requireLocalAuth(req, res)) return;
    const id = Number(path.split("/").pop());
    readJson(req)
      .then((body) => send(res, 200, { alert: { id, ...body } }))
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/admin/inventory") {
    if (!requireLocalAuth(req, res)) return;
    const branchId = url.searchParams.get("branchId");
    const state = url.searchParams.get("state");
    const categoryId = url.searchParams.get("categoryId");
    const search = (url.searchParams.get("search") || url.searchParams.get("q") || "").trim().toLowerCase();
    const rows = allInventoryRows().filter((row) => {
      if (branchId && Number(branchId) !== row.branch.id) return false;
      if (state && state !== "all" && row.inventoryStatus !== state) return false;
      if (categoryId && Number(categoryId) !== row.product.categories?.[0]?.id) return false;
      if (search) {
        const hay = `${row.product.name} ${row.product.sku}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    send(res, 200, rows);
    return;
  }

  if (req.method === "GET" && path === "/api/admin/inventory/matrix") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, allInventoryRows());
    return;
  }

  if (req.method === "POST" && path === "/api/admin/inventory/update") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        let branchId = body.branchId;
        let productId = body.productId;
        if (body.branchProductId && (branchId == null || productId == null)) {
          const match = allInventoryRows().find((row) => row.branchProduct.id === body.branchProductId);
          if (match) {
            branchId = match.branch.id;
            productId = match.product.id;
          }
        }
        const current = allInventoryRows().find(
          (row) => row.branch.id === Number(branchId) && row.product.id === Number(productId),
        );
        if (!current) {
          send(res, 404, { error: "Inventory record not found" });
          return;
        }
        const previous = current.branchProduct.inventory;
        const next =
          body.quantity != null ? Math.max(0, Number(body.quantity)) : Math.max(0, previous + Number(body.delta || 0));
        setInventoryQty(current.branch.id, current.product.id, next);
        const updated = makeInventoryRow(current.branch, current.product);
        send(res, 200, {
          inventory: updated.branchProduct,
          ledger: {
            id: Date.now(),
            movement: "adjustment",
            quantityDelta: next - previous,
            previousBalance: previous,
            newBalance: next,
            reason: body.reason || "Ajuste mock",
          },
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "GET" && path === "/api/admin/reports/sales-reconciliation") {
    if (!requireLocalAuth(req, res)) return;
    const issues = orders
      .filter((o) => {
        if (o.paymentStatus === "paid" && String(o.paymentLinkUrl || "").includes("sandbox")) return true;
        if (o.paymentStatus === "processing") return true;
        if (o.paymentStatus === "paid" && !o.paidAt) return true;
        if (o.orderNumber === "M-E5B70F2162349929") return true;
        return false;
      })
      .slice(0, 50)
      .map((o) => ({
        orderId: o.id,
        orderNumber: o.orderNumber,
        issue: o.paymentStatus === "processing" ? "payment_processing" : "reconcile",
        paymentStatus: o.paymentStatus,
        status: o.status,
        paymentMethod: o.paymentMethod ?? null,
        total: Number(o.total || 0),
        amountPaid: Number(o.amountPaid || 0),
        paymentEnvironment: o.paymentEnvironment ?? null,
        paidAt: o.paidAt ?? null,
        createdAt: o.createdAt,
      }));
    send(res, 200, {
      dateBasis: "paid_at",
      timezone: "America/Mexico_City",
      mutated: false,
      count: issues.length,
      issues,
    });
    return;
  }

  if (req.method === "GET" && path === "/api/admin/reports/branches") {
    if (!requireLocalAuth(req, res)) return;
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const inRange = (iso) => {
      if (!iso) return true;
      const t = new Date(iso).getTime();
      if (from && t < new Date(from).getTime()) return false;
      if (to && t >= new Date(to).getTime()) return false;
      return true;
    };
    send(
      res,
      200,
      branches.map((b) => {
        const branchOrders = orders.filter(
          (o) =>
            o.branchId === b.id &&
            isMockConfirmedSale(o) &&
            inRange(o.paidAt || o.createdAt || o.scheduledStart),
        );
        const revenue = branchOrders.reduce((sum, o) => sum + mockSaleGross(o), 0);
        const low = b.id === 2 ? 1 : 0;
        const out = 0;
        const inventoryCount = products.length * (b.id === 2 ? 12 : 20);
        const inventoryValue = products.reduce(
          (sum, p) => sum + p.price * (b.id === 2 ? 12 : 20),
          0,
        );
        return {
          branchId: b.id,
          branchName: b.name,
          orderCount: branchOrders.length,
          revenue: String(revenue),
          avgTicket: branchOrders.length ? revenue / branchOrders.length : 0,
          dateBasis: "paid_at",
          inventoryCount,
          inventoryValue: String(inventoryValue),
          lowStockCount: low,
          outOfStockCount: out,
        };
      }),
    );
    return;
  }

  if (req.method === "GET" && path === "/api/admin/users") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, mockUsers.filter((u) => u.role !== "customer").map(serializeMockUser));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/users") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        const email = String(body?.email || "").trim().toLowerCase();
        if (!email || !body?.role) {
          send(res, 400, { error: "email and role required" });
          return;
        }
        const existing = mockUsers.find((u) => u.email.toLowerCase() === email);
        if (existing && existing.role !== "customer") {
          send(res, 409, { error: "Ya existe un usuario operativo con ese correo", code: "USER_EXISTS" });
          return;
        }
        let user;
        let created = false;
        let promoted = false;
        const username =
          normalizeUsername(body.username) ||
          generateMockUsername({
            id: existing?.id,
            firstName: body.firstName,
            lastName: body.lastName,
            email,
          });
        if (mockUsers.some((u) => u.username === username && u.id !== existing?.id)) {
          send(res, 409, { error: "Ese usuario ya está en uso", code: "USERNAME_EXISTS" });
          return;
        }
        const temporaryPassword =
          String(body.password || "").trim() ||
          (body.generatePassword === false ? null : generateMockPassword());
        if (existing) {
          existing.role = body.role;
          existing.firstName = body.firstName ?? existing.firstName;
          existing.lastName = body.lastName ?? existing.lastName;
          existing.phone = body.phone ?? existing.phone;
          existing.username = username;
          if (temporaryPassword) existing.password = temporaryPassword;
          user = existing;
          promoted = true;
        } else {
          user = {
            id: `user_local_${Date.now()}`,
            email,
            username,
            password: temporaryPassword,
            firstName: body.firstName || "Nuevo",
            lastName: body.lastName || "Usuario",
            phone: body.phone || null,
            role: body.role,
          };
          mockUsers.push(user);
          created = true;
        }
        if (body.branchId) {
          const branchId = Number(body.branchId);
          const already = branchAssignments.find(
            (a) => a.branchId === branchId && a.userId === user.id,
          );
          if (!already) {
            if (body.isPrimary) {
              branchAssignments.forEach((a) => {
                if (a.branchId === branchId) a.isPrimary = false;
              });
            }
            branchAssignments.push({
              id: nextAssignmentId++,
              branchId,
              userId: user.id,
              role: body.branchRole || "staff",
              isPrimary: Boolean(body.isPrimary),
              active: true,
            });
          }
        }
        const safe = serializeMockUser(user);
        send(res, 201, {
          user: safe,
          created,
          promoted,
          inviteSent: false,
          username: user.username,
          temporaryPassword,
          message: promoted
            ? "Cliente existente promovido a usuario operativo"
            : "Usuario creado. Copia usuario y contraseña; la contraseña no se vuelve a mostrar.",
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const adminUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch) {
    if (!requireLocalAuth(req, res)) return;
    const userId = decodeURIComponent(adminUserMatch[1]);
    const user = mockUsers.find((u) => u.id === userId);
    if (!user) {
      send(res, 404, { error: "User not found" });
      return;
    }
    if (req.method === "GET") {
      send(res, 200, serializeMockUser(user));
      return;
    }
    if (req.method === "PATCH") {
      readJson(req)
        .then((body) => {
          if (body.firstName !== undefined) user.firstName = body.firstName;
          if (body.lastName !== undefined) user.lastName = body.lastName;
          if (body.phone !== undefined) user.phone = body.phone;
          if (body.role !== undefined) user.role = body.role;
          if (body.username !== undefined) {
            const username = normalizeUsername(body.username) || generateMockUsername(user);
            if (mockUsers.some((u) => u.username === username && u.id !== user.id)) {
              send(res, 409, { error: "Ese usuario ya está en uso", code: "USERNAME_EXISTS" });
              return;
            }
            user.username = username;
          }
          let temporaryPassword = null;
          if (body.password) temporaryPassword = String(body.password).trim();
          else if (body.generatePassword) temporaryPassword = generateMockPassword();
          if (temporaryPassword) user.password = temporaryPassword;
          send(res, 200, {
            ...serializeMockUser(user),
            temporaryPassword: temporaryPassword || undefined,
          });
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
  }

  if (req.method === "GET" && path === "/api/admin/category-responsibles") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, []);
    return;
  }

  const assignmentMatch = path.match(/^\/api\/admin\/branches\/(\d+)\/assignments(?:\/([^/]+))?$/);
  if (assignmentMatch) {
    if (!requireLocalAuth(req, res)) return;
    const branchId = Number(assignmentMatch[1]);
    const pathUserId = assignmentMatch[2] ? decodeURIComponent(assignmentMatch[2]) : null;
    if (req.method === "GET" && !pathUserId) {
      send(res, 200, teamForBranch(branchId));
      return;
    }
    if (req.method === "PUT" && !pathUserId) {
      readJson(req)
        .then((body) => {
          const userId = body.userId;
          if (!userId || !findMockUser(userId)) {
            send(res, 404, { error: "User not found" });
            return;
          }
          const existing = branchAssignments.find((a) => a.branchId === branchId && a.userId === userId);
          if (existing) {
            send(res, 409, { error: "Assignment already exists" });
            return;
          }
          if (body.isPrimary) {
            for (const a of branchAssignments) {
              if (a.branchId === branchId) a.isPrimary = false;
            }
          }
          const row = {
            id: nextAssignmentId++,
            branchId,
            userId,
            role: body.role || "branch_manager",
            isPrimary: Boolean(body.isPrimary),
            active: true,
          };
          branchAssignments.push(row);
          syncPrimaryResponsible(branchId);
          send(res, 201, row);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
    if (req.method === "PATCH" && !pathUserId) {
      readJson(req)
        .then((body) => {
          const row = branchAssignments.find((a) => a.branchId === branchId && a.userId === body.userId);
          if (!row) {
            send(res, 404, { error: "Assignment not found" });
            return;
          }
          if (body.isPrimary) {
            for (const a of branchAssignments) {
              if (a.branchId === branchId) a.isPrimary = false;
            }
            row.isPrimary = true;
          }
          if (body.role != null) row.role = body.role;
          if (body.active != null) row.active = body.active;
          if (body.isPrimary != null) row.isPrimary = body.isPrimary;
          syncPrimaryResponsible(branchId);
          send(res, 200, row);
        })
        .catch(() => send(res, 400, { error: "Invalid body" }));
      return;
    }
    if (req.method === "DELETE" && pathUserId) {
      const before = branchAssignments.length;
      branchAssignments = branchAssignments.filter(
        (a) => !(a.branchId === branchId && a.userId === pathUserId),
      );
      if (branchAssignments.length === before) {
        send(res, 404, { error: "Assignment not found" });
        return;
      }
      syncPrimaryResponsible(branchId);
      send(res, 204);
      return;
    }
  }

  if (req.method === "GET" && path === "/api/fulfillment/slots") {
    const date = url.searchParams.get("date") || new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Mexico_City",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const method = url.searchParams.get("method") === "delivery" ? "delivery" : "pickup";
    const branchId = Number(url.searchParams.get("branchId"));
    const cartId = url.searchParams.get("cartId");
    const b = branches.find((item) => item.id === branchId) || branches[0];
    const cart = cartId ? carts.get(cartId) : undefined;
    if (cart && cart.branch.id !== b.id) {
      send(res, 409, { error: "Cart branch mismatch" });
      return;
    }
    const cartLead = cart ? cartLeadMinutesForCart(cart) : 0;
    send(res, 200, mockFulfillmentSlots(b, date, method, cartLead));
    return;
  }

  if (req.method === "POST" && path === "/api/fulfillment/preview") {
    readJson(req)
      .then((body) => {
        const cart = carts.get(body?.cartId);
        if (!cart || !cart.items.length) {
          send(res, 409, { error: "Cart is empty" });
          return;
        }
        const method = body?.fulfillmentMethod === "delivery" ? "delivery" : "pickup";
        const scheduled = new Date(body?.scheduledStart);
        if (!Number.isFinite(scheduled.getTime())) {
          send(res, 400, { error: "Invalid scheduledStart" });
          return;
        }
        const date = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Mexico_City",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(scheduled);
        const slots = mockFulfillmentSlots(cart.branch, date, method, cartLeadMinutesForCart(cart));
        const slotMatch = slots.find((slot) => new Date(slot.start).getTime() === scheduled.getTime());
        const methodAvailable = method === "pickup"
          ? cart.branch.pickupAvailable !== false
          : cart.branch.deliveryAvailable !== false;
        const slotAvailable = Boolean(slotMatch && methodAvailable);
        const slotReason = !methodAvailable
          ? method === "delivery"
            ? "Esta sucursal no ofrece delivery."
            : "Esta sucursal no ofrece pickup."
          : !slotMatch
            ? "Este horario ya no está disponible para la sucursal."
            : null;
        const items = cart.items.map((item) => {
          const product = products.find((row) => row.id === item.productId);
          const availability = product?.availability?.find((row) => row.branchId === cart.branch.id);
          const requiredLeadMinutes = itemLeadMinutes({
            minimumLeadTimeHours: product?.minimumLeadTimeHours ?? 0,
            itemPreparationTimeMinutes: availability?.preparationTimeMinutes,
            branchPreparationTimeMinutes: cart.branch.preparationTimeMinutes,
          });
          const sellable = productSellable(product, cart.branch.id);
          const leadReady = isReadyForLead(scheduled, requiredLeadMinutes);
          const available = Boolean(
            slotAvailable &&
            product &&
            availability?.available &&
            sellable >= item.quantity &&
            leadReady,
          );
          return {
            cartItemId: item.id,
            productId: item.productId,
            name: item.name,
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
        send(res, 200, {
          scheduledStart: scheduled.toISOString(),
          slotAvailable,
          slotReason,
          items,
          unavailableItems: items.filter((item) => !item.available),
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/orders/preview") {
    readJson(req)
      .then((body) => {
        const cart = carts.get(body?.cartId);
        if (!cart || !cart.items.length) {
          send(res, 409, { error: "Cart is empty" });
          return;
        }
        const view = cartView(cart);
        const lines = view.items.map((item) => ({
          productId: item.productId,
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.lineTotal,
          available: true,
          reason: null,
        }));
        const subtotal = view.subtotal;
        const deliveryFee = body?.fulfillmentMethod === "delivery" ? 80 : 0;
        send(res, 200, {
          lines,
          subtotal,
          promotionDiscountTotal: 0,
          discountAmount: 0,
          discountPercent: null,
          couponCode: null,
          couponDiscount: 0,
          deliveryFee,
          total: subtotal + deliveryFee,
          errors: [],
        });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/products/export") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req).then(body => send(res, 200, {
      filename: "productos-inventario-mallorca.csv", contentType: "text/csv; charset=utf-8",
      content: exportLocalProducts(products, branches, body),
    })).catch(() => send(res, 400, { error: "Invalid export" }));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/products/bulk") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req)
      .then((body) => {
        send(res, 200, { updated: Array.isArray(body?.ids) ? body.ids.length : 0, errors: [] });
      })
      .catch(() => send(res, 400, { error: "Invalid body" }));
    return;
  }

  const dupMatch = path.match(/^\/api\/admin\/products\/(\d+)\/duplicate$/);
  if (req.method === "POST" && dupMatch) {
    if (!requireLocalAuth(req, res)) return;
    const source = products.find((p) => p.id === Number(dupMatch[1]));
    if (!source) {
      send(res, 404, { error: "Product not found" });
      return;
    }
    const copy = {
      ...source,
      id: products.length + 1,
      sku: `${source.sku}-COPY`,
      slug: `${source.slug}-copy`,
      name: `${source.name} (copia)`,
      status: "draft",
    };
    products.push(copy);
    send(res, 201, copy);
    return;
  }

  if (req.method === "GET" && path === "/api/admin/import-jobs") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, []);
    return;
  }

  if (req.method === "POST" && path === "/api/admin/products/import/preview") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req).then(body => send(res, 200, previewLocalProducts(body, products, branches, categories))).catch(() => send(res, 400, { error: "Invalid import" }));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/products/import") {
    if (!requireLocalAuth(req, res)) return;
    readJson(req).then(body => {
      const previous = body.idempotencyKey ? productImportAttempts.get(body.idempotencyKey) : undefined;
      const signature = JSON.stringify({ csv: body.csv, mapping: body.mapping, updateFields: body.updateFields, updateExisting: body.updateExisting });
      if (previous) {
        if (previous.signature !== signature) { send(res, 409, { error: "La clave ya pertenece a otra importación" }); return; }
        send(res, 200, previous.result); return;
      }
      const result = importLocalProducts(body, products, branches, categories, applyBranchConfigurations, setInventoryQty);
      if (body.idempotencyKey && !result.errors.length) productImportAttempts.set(body.idempotencyKey, { signature, result });
      send(res, 200, result);
    }).catch(() => send(res, 400, { error: "Invalid import" }));
    return;
  }

  if (req.method === "POST" && path === "/api/admin/inventory/import/preview") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, { rows: [], errors: [], valid: true });
    return;
  }

  if (req.method === "POST" && path === "/api/admin/inventory/import") {
    if (!requireLocalAuth(req, res)) return;
    send(res, 200, { imported: 0, errors: [], jobId: "mock-inv-job" });
    return;
  }

  send(res, 404, {
    error: `Local mock has no route for ${req.method} ${path}`,
    hint: "Add DATABASE_URL and run the real api-server for full coverage.",
  });
});

function readDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const mockDir = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [".env", ".env.example"]) {
    const full = path.join(mockDir, file);
    if (!fs.existsSync(full)) continue;
    const line = fs.readFileSync(full, "utf8").split(/\r?\n/).find((entry) => entry.startsWith("DATABASE_URL="));
    if (!line) continue;
    let value = line.slice("DATABASE_URL=".length).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) return value;
  }
  return null;
}

function stockPhotoPath(index) {
  return `/images/stock/temporada-${String(index).padStart(2, "0")}.webp`;
}

const PORTRAIT_STOCK = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44];

function galleryForEmptyBranch(slug) {
  const paths = PORTRAIT_STOCK.map(stockPhotoPath);
  if (slug === "lomas") return paths.slice(0, 8);
  if (slug === "reforma") return paths.slice(8, 16);
  return paths.slice(0, 6);
}

function branchFromDatabaseRow(row) {
  const storedGallery = Array.isArray(row.gallery) ? row.gallery.filter((url) => typeof url === "string" && url.trim()) : [];
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    shortName: row.short_name,
    shortDescription: row.short_description,
    description: row.description,
    street: row.street,
    externalNumber: row.external_number,
    internalNumber: row.internal_number,
    address: row.address,
    neighborhood: row.neighborhood,
    borough: row.borough,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    country: row.country,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    phone: row.phone,
    secondaryPhone: row.secondary_phone,
    whatsapp: row.whatsapp,
    whatsappDefaultMessage: row.whatsapp_default_message,
    email: row.email,
    ordersEmail: row.orders_email,
    reservationsEmail: row.reservations_email,
    mapsUrl: row.maps_url,
    openTableUrl: row.open_table_url,
    instagramUrl: row.instagram_url,
    reservationProvider: row.reservation_provider,
    reservationUrl: row.reservation_url,
    reservationCta: row.reservation_cta,
    imageUrl: row.image_url,
    gallery: storedGallery.length ? storedGallery : galleryForEmptyBranch(row.slug),
    hours: Array.isArray(row.hours) ? row.hours : [],
    pickupAvailable: row.pickup_available,
    deliveryAvailable: row.delivery_available,
    deliveryRadiusKm: row.delivery_radius_km == null ? null : Number(row.delivery_radius_km),
    minimumOrder: row.minimum_order == null ? null : Number(row.minimum_order),
    freeDeliveryFrom: row.free_delivery_from == null ? null : Number(row.free_delivery_from),
    preparationTimeMinutes: row.preparation_time_minutes,
    deliveryTimeMinutes: row.delivery_time_minutes,
    pickupSlotIntervalMinutes: row.pickup_slot_interval_minutes,
    pickupSlotCapacity: row.pickup_slot_capacity,
    deliveryFee: row.delivery_fee == null ? null : Number(row.delivery_fee),
    active: row.active,
    status: row.status,
    branchCode: row.branch_code,
    featured: row.featured,
  };
}

const catalogListeners = new Set();

function publishCatalogChange(productId, reason = "product") {
  const event = {
    productId,
    reason,
    changedAt: new Date().toISOString(),
  };
  for (const listener of catalogListeners) listener(event);
}

function asNumber(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function asNullableNumber(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function promotionFinalPrice(basePrice, promotion) {
  const safeBase = Math.max(0, asNumber(basePrice));
  const value = Math.max(0, asNumber(promotion.value));
  const raw = promotion.type === "fixed"
    ? value
    : promotion.type === "percentage"
      ? safeBase * (1 - Math.min(100, value) / 100)
      : safeBase - value;
  const finalPrice = Math.round(Math.max(0, Math.min(safeBase, raw)) * 100) / 100;
  return { finalPrice, savings: Math.round((safeBase - finalPrice) * 100) / 100 };
}

function catalogSignature(list) {
  return JSON.stringify(list.map((product) => ({
    id: product.id,
    name: product.name,
    slug: product.slug,
    price: product.price,
    salePrice: product.salePrice,
    status: product.status ?? "active",
    featured: Boolean(product.featured),
    seasonal: Boolean(product.seasonal),
    imageUrl: product.imageUrl ?? null,
    availability: (product.availability ?? []).map((row) => [
      row.branchId,
      row.available,
      row.inventory,
      row.price,
      row.salePrice,
    ]),
  })));
}

function applyCatalogSnapshot(nextProducts, nextCategories) {
  const changed = catalogSignature(products) !== catalogSignature(nextProducts);
  if (!changed && nextCategories == null) return false;
  const previousIds = new Set(products.map((product) => product.id));
  products.splice(0, products.length, ...nextProducts);
  nextProductId = products.reduce((max, product) => Math.max(max, product.id), 0) + 1;
  if (nextCategories?.length) {
    categories.splice(0, categories.length, ...nextCategories);
  }
  if (!changed) return false;
  const changedIds = new Set(previousIds);
  for (const product of nextProducts) changedIds.add(product.id);
  for (const id of changedIds) publishCatalogChange(id, "product");
  const visible = nextProducts.filter((product) => (product.status ?? "active") === "active").length;
  console.log(`[local-mock-api] storefront products synced from database (${visible} active / ${nextProducts.length})`);
  return true;
}

async function readCatalogFromDatabase(client) {
  const { rows: productRows } = await client.query(`
    select p.id, p.sku, p.name, p.slug, p.short_description, p.description, p.price, p.sale_price,
           p.image_url, p.gallery, p.tags, p.featured, p.seasonal, p.status, p.minimum_lead_time_hours,
           p.category_id, c.name as category_name, c.slug as category_slug
    from products p
    join categories c on c.id = p.category_id
    order by p.name
  `);
  if (!productRows.length) return null;
  const ids = productRows.map((row) => row.id);
  const { rows: linkRows } = await client.query(`
    select pc.product_id, pc.is_primary, c.id, c.name, c.slug
    from product_categories pc
    join categories c on c.id = pc.category_id
    where pc.product_id = any($1::int[])
  `, [ids]);
  const { rows: stockRows } = await client.query(`
    select bp.product_id, bp.branch_id, bp.available, bp.inventory, bp.min_stock, bp.critical_stock,
           bp.auto_alert_enabled, bp.alert_state, bp.price_override, bp.sale_price_override,
           bp.preparation_time_minutes, bp.pickup_available, bp.delivery_available,
           b.slug as branch_slug, b.name as branch_name, b.preparation_time_minutes as branch_prep
    from branch_products bp
    join branches b on b.id = bp.branch_id
    where b.active = true and bp.product_id = any($1::int[])
  `, [ids]);
  const { rows: categoryRows } = await client.query(`
    select id, name, slug, description, image_url
    from categories
    where active = true
    order by sort_order, id
  `);
  let promoRows = [];
  let promoBranchRows = [];
  try {
    const promos = await client.query(`
      select id, product_id, name, type, value, starts_at, ends_at
      from promotions
      where cancelled_at is null and starts_at <= now() and ends_at >= now()
        and product_id = any($1::int[])
    `, [ids]);
    promoRows = promos.rows;
    if (promoRows.length) {
      const promoBranches = await client.query(`
        select promotion_id, branch_id
        from promotion_branches
        where promotion_id = any($1::int[])
      `, [promoRows.map((row) => row.id)]);
      promoBranchRows = promoBranches.rows;
    }
  } catch {
    promoRows = [];
    promoBranchRows = [];
  }

  const categoriesByProduct = new Map();
  for (const row of linkRows) {
    const list = categoriesByProduct.get(row.product_id) ?? [];
    list.push({ id: row.id, name: row.name, slug: row.slug, isPrimary: Boolean(row.is_primary) });
    categoriesByProduct.set(row.product_id, list);
  }
  const stockByProduct = new Map();
  for (const row of stockRows) {
    const list = stockByProduct.get(row.product_id) ?? [];
    list.push(row);
    stockByProduct.set(row.product_id, list);
  }
  const branchesByPromo = new Map();
  for (const row of promoBranchRows) {
    const list = branchesByPromo.get(row.promotion_id) ?? [];
    list.push(row.branch_id);
    branchesByPromo.set(row.promotion_id, list);
  }
  const promoByProduct = new Map();
  for (const row of promoRows) {
    const current = promoByProduct.get(row.product_id);
    if (!current || new Date(row.starts_at) > new Date(current.starts_at)) promoByProduct.set(row.product_id, row);
  }

  const nextProducts = productRows.map((row) => {
    const price = asNumber(row.price);
    const salePrice = asNullableNumber(row.sale_price);
    const promo = promoByProduct.get(row.id);
    const productCategories = categoriesByProduct.get(row.id) ?? [{
      id: row.category_id,
      name: row.category_name,
      slug: row.category_slug,
      isPrimary: true,
    }];
    const availabilityRows = (stockByProduct.get(row.id) ?? []).map((stock) => {
      const basePrice = asNullableNumber(stock.price_override) ?? price;
      const legacySale = stock.sale_price_override == null ? salePrice : asNullableNumber(stock.sale_price_override);
      const promoBranches = promo ? (branchesByPromo.get(promo.id) ?? []) : [];
      const promoApplies = Boolean(promo) && (promoBranches.length === 0 || promoBranches.includes(stock.branch_id));
      const priced = promoApplies ? promotionFinalPrice(basePrice, promo) : null;
      const inventory = asNumber(stock.inventory);
      return availability(stock.branch_id, stock.branch_slug, stock.branch_name, basePrice, {
        available: stock.available !== false,
        inventory,
        minStock: asNumber(stock.min_stock),
        criticalStock: stock.critical_stock == null ? null : asNumber(stock.critical_stock),
        autoAlertEnabled: stock.auto_alert_enabled !== false,
        alertState: stock.alert_state,
        priceOverride: asNullableNumber(stock.price_override),
        salePriceOverride: asNullableNumber(stock.sale_price_override),
        salePrice: priced?.finalPrice ?? legacySale,
        preparationTimeMinutes: stock.preparation_time_minutes ?? stock.branch_prep ?? asNumber(row.minimum_lead_time_hours) * 60,
        pickupAvailable: stock.pickup_available !== false,
        deliveryAvailable: stock.delivery_available !== false,
        promotion: promoApplies ? {
          id: promo.id,
          name: promo.name,
          type: promo.type,
          value: asNumber(promo.value),
          startsAt: new Date(promo.starts_at).toISOString(),
          endsAt: new Date(promo.ends_at).toISOString(),
          status: "active",
          finalPrice: priced.finalPrice,
          savings: priced.savings,
          branchIds: promoBranches,
        } : null,
      });
    });
    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      slug: row.slug,
      shortDescription: row.short_description,
      description: row.description,
      price,
      salePrice,
      categoryName: row.category_name,
      categorySlug: row.category_slug,
      categories: productCategories,
      tags: Array.isArray(row.tags) ? row.tags : [],
      crossSellProductIds: [],
      imageUrl: row.image_url,
      gallery: Array.isArray(row.gallery) ? row.gallery : [],
      featured: Boolean(row.featured),
      seasonal: Boolean(row.seasonal),
      status: row.status ?? "active",
      minimumLeadTimeHours: asNumber(row.minimum_lead_time_hours),
      availability: availabilityRows,
    };
  });

  const activeProducts = nextProducts.filter((product) => product.status === "active");
  const nextCategories = categoryRows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    imageUrl: row.image_url,
    productCount: activeProducts.filter((product) =>
      product.categorySlug === row.slug || (product.categories ?? []).some((category) => category.slug === row.slug),
    ).length,
  }));
  return { products: nextProducts, categories: nextCategories };
}

async function syncProductsFromDatabase(client) {
  const owned = !client;
  let connection = client;
  if (!connection) {
    const connectionString = readDatabaseUrl();
    if (!connectionString) return;
    const requireFromDb = createRequire(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../lib/db/package.json"),
    );
    const { Client } = requireFromDb("pg");
    connection = new Client({ connectionString, ssl: { rejectUnauthorized: false } });
    connection.on("error", (err) => {
      console.error("[local-mock-api] database connection error", err.message);
    });
    await connection.connect();
  }
  try {
    const snapshot = await readCatalogFromDatabase(connection);
    if (snapshot) applyCatalogSnapshot(snapshot.products, snapshot.categories);
  } finally {
    if (owned) await connection.end();
  }
}

async function hydrateBranchesFromDatabase() {
  if (process.env.PORT === "0") return;
  const connectionString = readDatabaseUrl();
  if (!connectionString) {
    console.log("[local-mock-api] no DATABASE_URL; storefront branches stay on local seed");
    return;
  }
  const requireFromDb = createRequire(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../lib/db/package.json"),
  );
  const { Client } = requireFromDb("pg");
  const client = new Client({ connectionString, ssl: { rejectUnauthorized: false } });
  client.on("error", (err) => {
    console.error("[local-mock-api] database connection error", err.message);
  });
  await client.connect();
  try {
    const { rows } = await client.query("select * from branches order by id");
    if (rows.length) {
      for (const row of rows) {
        const mapped = branchFromDatabaseRow(row);
        const idx = branches.findIndex((item) => item.id === mapped.id || item.slug === mapped.slug);
        if (idx >= 0) {
          branches[idx] = { ...branches[idx], ...mapped };
        } else {
          branches.push(mapped);
        }
      }
      console.log(`[local-mock-api] storefront branches loaded from database (${rows.length})`);
    }
    await syncProductsFromDatabase(client);
  } finally {
    await client.end();
  }
}

function startCatalogSync() {
  if (!readDatabaseUrl()) return;
  setInterval(() => {
    syncProductsFromDatabase().catch((err) => {
      console.error("[local-mock-api] product sync failed", err.message);
    });
  }, 5000);
}

hydrateBranchesFromDatabase()
  .catch((err) => {
    console.error("[local-mock-api] could not load branches from database; using seed", err.message);
  })
  .finally(() => {
    startCatalogSync();
    const bindHost = process.env.MOCK_BIND_HOST || "127.0.0.1";
    server.listen(PORT, bindHost, () => {
      console.log(`[local-mock-api] listening on http://${bindHost}:${server.address().port}`);
      console.log(`[local-mock-api] auth: Authorization: Bearer local-dev`);
    });
  });
