import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import test from "node:test";
import { eq } from "drizzle-orm";
import {
  branchProductsTable,
  branchesTable,
  cartsTable,
  categoriesTable,
  db,
  pool,
  productsTable,
} from "@workspace/db";
import apiRouter from "./index.ts";

const key = `cart-${Date.now()}-${process.pid}`;
let server: Server;
let baseUrl = "";
let branchId = 0;
let productId = 0;
let categoryId = 0;

async function request(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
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
}

test.before(async () => {
  const [category] = await db
    .insert(categoriesTable)
    .values({ name: `CartCat ${key}`, slug: `cart-cat-${key}`, active: true, sortOrder: 1 })
    .returning();
  categoryId = category.id;
  const [branch] = await db
    .insert(branchesTable)
    .values({
      name: `Cart Branch ${key}`,
      slug: `cart-br-${key}`,
      shortName: "Cart",
      address: "Calle 1",
      neighborhood: "Roma",
      city: "CDMX",
      state: "CDMX",
      postalCode: "06700",
      phone: "5553333333",
      email: `cart-${key}@example.invalid`,
      mapsUrl: "https://maps.example.invalid",
      active: true,
      status: "active",
    })
    .returning();
  branchId = branch.id;
  const [product] = await db
    .insert(productsTable)
    .values({
      sku: `CART-${key}`,
      name: `Cart Prod ${key}`,
      slug: `cart-prod-${key}`,
      shortDescription: "c",
      description: "c",
      price: 80,
      categoryId,
      status: "active",
    })
    .returning();
  productId = product.id;
  await db.insert(branchProductsTable).values({
    branchId,
    productId,
    available: true,
    inventory: 20,
  });

  const app: Express = express();
  app.use(express.json());
  app.use("/api", apiRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await db.delete(cartsTable).where(eq(cartsTable.branchId, branchId));
  await db.delete(branchProductsTable).where(eq(branchProductsTable.productId, productId));
  await db.delete(productsTable).where(eq(productsTable.id, productId));
  await db.delete(branchesTable).where(eq(branchesTable.id, branchId));
  await db.delete(categoriesTable).where(eq(categoriesTable.id, categoryId));
  await pool.end();
});

test("guest cart flow requires access token; UUID alone is insufficient", async () => {
  const created = await request("/api/cart/session", {
    method: "POST",
    body: JSON.stringify({ branchId }),
  });
  assert.equal(created.status, 200);
  assert.ok(created.body.id);
  assert.ok(typeof created.body.accessToken === "string" && created.body.accessToken.length >= 32);

  const cartId = created.body.id as string;
  const token = created.body.accessToken as string;

  const deniedGet = await request(`/api/cart/${cartId}`);
  assert.equal(deniedGet.status, 404);

  const okGet = await request(`/api/cart/${cartId}`, {
    headers: { "x-cart-token": token },
  });
  assert.equal(okGet.status, 200);
  assert.equal(okGet.body.id, cartId);

  const deniedAdd = await request(`/api/cart/${cartId}/items`, {
    method: "POST",
    body: JSON.stringify({ productId, quantity: 1 }),
  });
  assert.equal(deniedAdd.status, 404);

  const okAdd = await request(`/api/cart/${cartId}/items`, {
    method: "POST",
    headers: { "x-cart-token": token },
    body: JSON.stringify({ productId, quantity: 2 }),
  });
  assert.equal(okAdd.status, 200);
  assert.equal(okAdd.body.items?.[0]?.quantity, 2);

  const other = await request("/api/cart/session", {
    method: "POST",
    body: JSON.stringify({ branchId }),
  });
  assert.equal(other.status, 200);
  const foreignToken = other.body.accessToken as string;

  const cross = await request(`/api/cart/${cartId}`, {
    headers: { "x-cart-token": foreignToken },
  });
  assert.equal(cross.status, 404);

  const recovered = await request("/api/cart/session", {
    method: "POST",
    body: JSON.stringify({ branchId, cartId }),
    headers: { "x-cart-token": token },
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.id, cartId);
});

test("checkout preview without cart token is denied", async () => {
  const created = await request("/api/cart/session", {
    method: "POST",
    body: JSON.stringify({ branchId }),
  });
  assert.equal(created.status, 200);
  const cartId = created.body.id as string;
  const token = created.body.accessToken as string;

  await request(`/api/cart/${cartId}/items`, {
    method: "POST",
    headers: { "x-cart-token": token },
    body: JSON.stringify({ productId, quantity: 1 }),
  });

  const payload = {
    cartId,
    fulfillmentMethod: "pickup",
    customerName: "Test",
    customerEmail: "preview@example.invalid",
    customerPhone: "5550000000",
    scheduledStart: new Date(Date.now() + 3_600_000).toISOString(),
    paymentMethod: "CASH_ON_PICKUP",
  };

  const denied = await request("/api/orders/preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  assert.equal(denied.status, 404);

  const withToken = await request("/api/orders/preview", {
    method: "POST",
    headers: { "x-cart-token": token },
    body: JSON.stringify(payload),
  });
  // Authz gate cleared; business validation may still reject (slot/branch rules).
  assert.notEqual(withToken.status, 404);
  assert.notEqual(withToken.status, 401);
});

test("legacy cart with null access_token is minted on session recover", async () => {
  const legacyId = crypto.randomUUID();
  await db.insert(cartsTable).values({
    id: legacyId,
    branchId,
    accessToken: null,
    status: "active",
  });

  const [row] = await db.select().from(cartsTable).where(eq(cartsTable.id, legacyId));
  assert.ok(row);
  assert.equal(row.accessToken, null);

  // Session recover mints and returns the capability secret (do not GET first —
  // requireCartAccess would mint a secret the client never receives).
  const minted = await request("/api/cart/session", {
    method: "POST",
    body: JSON.stringify({ branchId, cartId: legacyId }),
  });
  assert.equal(minted.status, 200);
  assert.equal(minted.body.id, legacyId);
  assert.ok(typeof minted.body.accessToken === "string" && minted.body.accessToken.length >= 32);

  const stillDenied = await request(`/api/cart/${legacyId}`);
  assert.equal(stillDenied.status, 404);

  const withToken = await request(`/api/cart/${legacyId}`, {
    headers: { "x-cart-token": minted.body.accessToken },
  });
  assert.equal(withToken.status, 200);
});
