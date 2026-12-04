import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import test from "node:test";
import { eq } from "drizzle-orm";
import {
  branchProductsTable,
  branchesTable,
  branchUserAssignmentsTable,
  categoriesTable,
  categoryResponsibleAssignmentsTable,
  db,
  ordersTable,
  pool,
  productsTable,
  usersTable,
  type User,
} from "@workspace/db";
import apiRouter from "./index.ts";

const key = `iso-${Date.now()}-${process.pid}`;
let server: Server;
let baseUrl = "";
let branchA = 0;
let branchB = 0;
let categoryId = 0;
let productA = 0;
let productB = 0;
let orderA = "";
let orderB = "";
let staffA: User;
let staffB: User;
let admin: User;
let customer: User;

function withUser(user: User | undefined) {
  const app: Express = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (user) {
      req.localUser = user;
      req.userId = user.id;
    }
    next();
  });
  app.use("/api", apiRouter);
  return app;
}

async function listen(app: Express): Promise<{ server: Server; baseUrl: string }> {
  const s = createServer(app);
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const address = s.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { server: s, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function json(
  path: string,
  init: RequestInit = {},
  user?: User,
): Promise<{ status: number; body: any }> {
  const app = withUser(user);
  const { server: s, baseUrl: url } = await listen(app);
  try {
    const response = await fetch(`${url}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  } finally {
    await new Promise<void>((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
  }
}

function branchValues(slug: string, name: string) {
  return {
    name,
    slug,
    shortName: name.slice(0, 12),
    address: "Calle Test 1",
    neighborhood: "Polanco",
    city: "CDMX",
    state: "CDMX",
    postalCode: "11560",
    phone: "5550000000",
    email: `${slug}@example.invalid`,
    mapsUrl: "https://maps.example.invalid",
    active: true,
    status: "active" as const,
  };
}

test.before(async () => {
  const [category] = await db
    .insert(categoriesTable)
    .values({
      name: `Cat ${key}`,
      slug: `cat-${key}`,
      active: true,
      sortOrder: 1,
    })
    .returning();
  categoryId = category.id;

  const [a] = await db.insert(branchesTable).values(branchValues(`a-${key}`, `Sucursal A ${key}`)).returning();
  const [b] = await db.insert(branchesTable).values(branchValues(`b-${key}`, `Sucursal B ${key}`)).returning();
  branchA = a.id;
  branchB = b.id;

  const [pa] = await db
    .insert(productsTable)
    .values({
      sku: `SKU-A-${key}`,
      name: `Prod A ${key}`,
      slug: `prod-a-${key}`,
      shortDescription: "A",
      description: "A",
      price: 100,
      categoryId,
      status: "active",
    })
    .returning();
  const [pb] = await db
    .insert(productsTable)
    .values({
      sku: `SKU-B-${key}`,
      name: `Prod B ${key}`,
      slug: `prod-b-${key}`,
      shortDescription: "B",
      description: "B",
      price: 120,
      categoryId,
      status: "active",
    })
    .returning();
  productA = pa.id;
  productB = pb.id;

  await db.insert(branchProductsTable).values([
    { branchId: branchA, productId: productA, available: true, inventory: 5 },
    { branchId: branchB, productId: productB, available: true, inventory: 7 },
  ]);

  [staffA] = await db
    .insert(usersTable)
    .values({
      id: `staff-a-${key}`,
      email: `staff-a-${key}@example.invalid`,
      firstName: "Staff",
      lastName: "A",
      role: "staff",
    })
    .returning();
  [staffB] = await db
    .insert(usersTable)
    .values({
      id: `staff-b-${key}`,
      email: `staff-b-${key}@example.invalid`,
      firstName: "Staff",
      lastName: "B",
      role: "staff",
    })
    .returning();
  [admin] = await db
    .insert(usersTable)
    .values({
      id: `admin-${key}`,
      email: `admin-${key}@example.invalid`,
      firstName: "Admin",
      lastName: "Global",
      role: "admin",
    })
    .returning();
  [customer] = await db
    .insert(usersTable)
    .values({
      id: `customer-${key}`,
      email: `customer-${key}@example.invalid`,
      firstName: "Cust",
      lastName: "Omer",
      role: "customer",
    })
    .returning();

  await db.insert(branchUserAssignmentsTable).values([
    { branchId: branchA, userId: staffA.id, role: "staff", active: true },
    { branchId: branchB, userId: staffB.id, role: "staff", active: true },
  ]);

  await db.insert(categoryResponsibleAssignmentsTable).values([
    { branchId: branchA, categoryId, userId: staffA.id },
    { branchId: branchB, categoryId, userId: staffB.id },
  ]);

  const start = new Date(Date.now() + 3_600_000);
  const end = new Date(start.getTime() + 1_800_000);
  orderA = `ord-a-${key}`;
  orderB = `ord-b-${key}`;
  await db.insert(ordersTable).values([
    {
      id: orderA,
      orderNumber: `A-${key}`,
      guestAccessToken: "token-a-secret-value-001",
      branchId: branchA,
      fulfillmentMethod: "pickup",
      scheduledStart: start,
      scheduledEnd: end,
      customerEmail: "a@example.invalid",
      customerName: "Cliente A",
      customerPhone: "5551111111",
      subtotal: 100,
      total: 100,
      status: "confirmed",
      paymentStatus: "paid",
    },
    {
      id: orderB,
      orderNumber: `B-${key}`,
      guestAccessToken: "token-b-secret-value-002",
      branchId: branchB,
      fulfillmentMethod: "pickup",
      scheduledStart: start,
      scheduledEnd: end,
      customerEmail: "b@example.invalid",
      customerName: "Cliente B",
      customerPhone: "5552222222",
      subtotal: 120,
      total: 120,
      status: "confirmed",
      paymentStatus: "paid",
    },
  ]);

  // Keep a default server unused; helpers spawn per-request servers with actor.
  const idle = express();
  server = createServer(idle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = "unused";
});

test.after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await db.delete(ordersTable).where(eq(ordersTable.id, orderA));
  await db.delete(ordersTable).where(eq(ordersTable.id, orderB));
  await db.delete(categoryResponsibleAssignmentsTable).where(eq(categoryResponsibleAssignmentsTable.categoryId, categoryId));
  await db.delete(branchUserAssignmentsTable).where(eq(branchUserAssignmentsTable.userId, staffA.id));
  await db.delete(branchUserAssignmentsTable).where(eq(branchUserAssignmentsTable.userId, staffB.id));
  await db.delete(branchProductsTable).where(eq(branchProductsTable.productId, productA));
  await db.delete(branchProductsTable).where(eq(branchProductsTable.productId, productB));
  await db.delete(productsTable).where(eq(productsTable.id, productA));
  await db.delete(productsTable).where(eq(productsTable.id, productB));
  await db.delete(branchesTable).where(eq(branchesTable.id, branchA));
  await db.delete(branchesTable).where(eq(branchesTable.id, branchB));
  await db.delete(categoriesTable).where(eq(categoriesTable.id, categoryId));
  await db.delete(usersTable).where(eq(usersTable.id, staffA.id));
  await db.delete(usersTable).where(eq(usersTable.id, staffB.id));
  await db.delete(usersTable).where(eq(usersTable.id, admin.id));
  await db.delete(usersTable).where(eq(usersTable.id, customer.id));
  await pool.end();
});

test("anonymous cannot list admin orders", async () => {
  const res = await json("/api/admin/orders", {}, undefined);
  assert.equal(res.status, 401);
});

test("customer role cannot access admin orders", async () => {
  const res = await json("/api/admin/orders", {}, customer);
  assert.equal(res.status, 403);
});

test("staff A sees only branch A orders and is denied branch B filter", async () => {
  const list = await json("/api/admin/orders", {}, staffA);
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body));
  const ids = list.body.map((row: { id: string }) => row.id);
  assert.ok(ids.includes(orderA));
  assert.equal(ids.includes(orderB), false);

  const denied = await json(`/api/admin/orders?branchId=${branchB}`, {}, staffA);
  assert.equal(denied.status, 403);

  const detailB = await json(`/api/admin/orders/${orderB}`, {}, staffA);
  assert.equal(detailB.status, 403);
});

test("staff B cannot read branch A order detail (IDOR)", async () => {
  const detailA = await json(`/api/admin/orders/${orderA}`, {}, staffB);
  assert.equal(detailA.status, 403);
});

test("admin global sees both branches in orders and reports", async () => {
  const list = await json("/api/admin/orders", {}, admin);
  assert.equal(list.status, 200);
  const ids = list.body.map((row: { id: string }) => row.id);
  assert.ok(ids.includes(orderA));
  assert.ok(ids.includes(orderB));

  const reports = await json("/api/admin/reports/branches", {}, admin);
  assert.equal(reports.status, 200);
  const branchIds = reports.body.map((row: { branchId: number }) => row.branchId);
  assert.ok(branchIds.includes(branchA));
  assert.ok(branchIds.includes(branchB));
});

test("staff A reports exclude branch B", async () => {
  const reports = await json("/api/admin/reports/branches", {}, staffA);
  assert.equal(reports.status, 200);
  const branchIds = reports.body.map((row: { branchId: number }) => row.branchId);
  assert.ok(branchIds.includes(branchA));
  assert.equal(branchIds.includes(branchB), false);
});

test("category-responsibles are scoped for staff; mutate requires global", async () => {
  const scoped = await json("/api/admin/category-responsibles", {}, staffA);
  assert.equal(scoped.status, 200);
  assert.ok(Array.isArray(scoped.body));
  assert.ok(scoped.body.every((row: { branchId: number }) => row.branchId === branchA));

  const cross = await json(`/api/admin/category-responsibles?branchId=${branchB}`, {}, staffA);
  assert.equal(cross.status, 403);

  const mutate = await json(
    "/api/admin/category-responsibles",
    {
      method: "PUT",
      body: JSON.stringify({ branchId: branchB, categoryId, userId: staffA.id }),
    },
    staffA,
  );
  assert.equal(mutate.status, 403);
});

test("staff A cannot patch branch B", async () => {
  const res = await json(
    `/api/admin/branches/${branchB}`,
    { method: "PATCH", body: JSON.stringify({ name: "Hijack" }) },
    staffA,
  );
  assert.equal(res.status, 403);
});

test("anonymous denied on admin sample surface", async () => {
  const paths = [
    "/api/admin/orders",
    "/api/admin/inventory/alerts",
    "/api/admin/customers/search?q=a",
    "/api/admin/products",
    "/api/admin/reports/branches",
    "/api/admin/branches",
  ];
  for (const path of paths) {
    const res = await json(path, {}, undefined);
    assert.equal(res.status, 401, path);
  }
});

test("staff A inventory alerts deny cross-branch filter; customers search scoped", async () => {
  const deniedAlerts = await json(`/api/admin/inventory/alerts?branchId=${branchB}`, {}, staffA);
  assert.equal(deniedAlerts.status, 403);

  const okAlerts = await json(`/api/admin/inventory/alerts?branchId=${branchA}`, {}, staffA);
  assert.ok(okAlerts.status === 200 || okAlerts.status === 400);

  const customers = await json(`/api/admin/customers/search?q=${encodeURIComponent("Cliente")}`, {}, staffA);
  assert.equal(customers.status, 200);
  assert.ok(Array.isArray(customers.body));
  for (const row of customers.body) {
    if (row.customerEmail) {
      assert.notEqual(row.customerEmail, "b@example.invalid");
    }
  }
});

test("staff A product promotions and export stay in scope; IDOR product B promotions", async () => {
  const promosB = await json(`/api/admin/products/${productB}/promotions`, {}, staffA);
  assert.ok([403, 404].includes(promosB.status));

  const promosA = await json(`/api/admin/products/${productA}/promotions`, {}, staffA);
  assert.ok([200, 403, 404].includes(promosA.status));

  const exportRes = await json(
    "/api/admin/products/export",
    {
      method: "POST",
      body: JSON.stringify({ ids: [productB], format: "csv", reimportable: true }),
    },
    staffA,
  );
  assert.ok([200, 403, 404].includes(exportRes.status));
  if (exportRes.status === 200 && typeof exportRes.body?.content === "string") {
    assert.equal(exportRes.body.content.includes(`SKU-B-${key}`), false);
  }
});

test("customer cannot open admin inventory or products export", async () => {
  const asCustomer = await json("/api/admin/inventory/alerts", {}, customer);
  assert.equal(asCustomer.status, 403);
  const exportRes = await json(
    "/api/admin/products/export",
    { method: "POST", body: JSON.stringify({ format: "csv" }) },
    customer,
  );
  assert.equal(exportRes.status, 403);
});

void baseUrl;
