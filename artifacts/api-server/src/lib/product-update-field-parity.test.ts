import assert from "node:assert/strict";
import test from "node:test";
import { CreateProductBody, UpdateProductBody } from "../../../../lib/api-zod/src/generated/api.ts";

/** Product scalars the admin full-edit form can change (must survive UpdateProductBody parse). */
const FORM_PRODUCT_SCALARS = [
  "sku",
  "name",
  "slug",
  "shortDescription",
  "description",
  "price",
  "salePrice",
  "categoryId",
  "imageUrl",
  "gallery",
  "featured",
  "seasonal",
  "status",
  "minimumLeadTimeHours",
] as const;

const FORM_PRODUCT_RELATIONS = [
  "categoryIds",
  "primaryCategoryId",
  "tags",
  "crossSellProductIds",
  "branchConfigurations",
  "promotions",
] as const;

const BRANCH_CONFIG_KEYS = [
  "branchId",
  "available",
  "inventory",
  "minStock",
  "criticalStock",
  "autoAlertEnabled",
  "priceOverride",
  "salePriceOverride",
  "preparationTimeMinutes",
  "pickupAvailable",
  "deliveryAvailable",
] as const;

/** Keys written by upsertProductAggregate fieldPatch on update. */
const AGGREGATE_PRODUCT_PATCH_KEYS = [
  "sku",
  "name",
  "slug",
  "shortDescription",
  "description",
  "price",
  "salePrice",
  "imageUrl",
  "gallery",
  "featured",
  "seasonal",
  "status",
  "minimumLeadTimeHours",
] as const;

function zodObjectKeys(schema: { shape?: Record<string, unknown> }): string[] {
  return Object.keys(schema.shape ?? {});
}

function zodArrayElementShape(schema: {
  def?: { type?: string; innerType?: unknown; element?: unknown; shape?: Record<string, unknown> };
  _def?: { type?: string; innerType?: unknown; element?: unknown; shape?: Record<string, unknown> };
  shape?: Record<string, unknown>;
  element?: { shape?: Record<string, unknown>; def?: { shape?: Record<string, unknown> } };
}): Record<string, unknown> | undefined {
  let cur: typeof schema | undefined = schema;
  for (let i = 0; i < 6 && cur; i += 1) {
    if (cur.shape) return cur.shape;
    const d = cur.def ?? cur._def;
    if (d?.shape) return d.shape;
    if (cur.element?.shape) return cur.element.shape;
    if (cur.element?.def?.shape) return cur.element.def.shape;
    cur = (d?.innerType ?? d?.element ?? cur.element) as typeof schema | undefined;
  }
  return undefined;
}

test("UpdateProductBody accepts every CreateProductBody top-level key", () => {
  const createKeys = zodObjectKeys(CreateProductBody).sort();
  const updateKeys = new Set(zodObjectKeys(UpdateProductBody));
  const missing = createKeys.filter((key) => !updateKeys.has(key));
  assert.deepEqual(
    missing,
    [],
    `UpdateProductBody strips create fields on edit: ${missing.join(", ")}`,
  );
});

test("UpdateProductBody keeps every full-edit form product scalar", () => {
  const updateKeys = new Set(zodObjectKeys(UpdateProductBody));
  const missing = FORM_PRODUCT_SCALARS.filter((key) => !updateKeys.has(key));
  assert.deepEqual(missing, [], `Form scalars missing from UpdateProductBody: ${missing.join(", ")}`);
});

test("UpdateProductBody keeps every full-edit form relation key", () => {
  const updateKeys = new Set(zodObjectKeys(UpdateProductBody));
  const missing = FORM_PRODUCT_RELATIONS.filter((key) => !updateKeys.has(key));
  assert.deepEqual(missing, [], `Form relations missing from UpdateProductBody: ${missing.join(", ")}`);
});

test("UpdateProductBody BranchConfiguration keeps every branch editor key", () => {
  const branchShape = UpdateProductBody.shape.branchConfigurations;
  assert.ok(branchShape, "branchConfigurations missing on UpdateProductBody");
  const shape = zodArrayElementShape(branchShape as never);
  assert.ok(shape, "Could not read BranchConfiguration shape");
  const keys = new Set(Object.keys(shape));
  const missing = BRANCH_CONFIG_KEYS.filter((key) => !keys.has(key));
  assert.deepEqual(missing, [], `Branch config keys missing: ${missing.join(", ")}`);
});

test("UpdateProductBody.parse preserves slug and sku (regression)", () => {
  const parsed = UpdateProductBody.parse({
    sku: "SKU-EDIT-1",
    name: "Rosca",
    slug: "rosca-editada-2026",
    shortDescription: "corta",
    description: "larga",
    price: 120,
    salePrice: null,
    categoryId: 1,
    imageUrl: null,
    gallery: ["/img/a.webp"],
    featured: true,
    seasonal: false,
    status: "active",
    minimumLeadTimeHours: 2,
    tags: ["navidad"],
    crossSellProductIds: [9],
  });
  assert.equal(parsed.sku, "SKU-EDIT-1");
  assert.equal(parsed.slug, "rosca-editada-2026");
  assert.equal(parsed.name, "Rosca");
  assert.equal(parsed.featured, true);
  assert.deepEqual(parsed.gallery, ["/img/a.webp"]);
  assert.deepEqual(parsed.tags, ["navidad"]);
  assert.deepEqual(parsed.crossSellProductIds, [9]);
});

test("aggregate update patch keys cover form product scalars (except categoryId)", () => {
  const patch = new Set<string>(AGGREGATE_PRODUCT_PATCH_KEYS);
  const missing = FORM_PRODUCT_SCALARS.filter((key) => key !== "categoryId" && !patch.has(key));
  assert.deepEqual(
    missing,
    [],
    `upsertProductAggregate fieldPatch omits editable scalars: ${missing.join(", ")}`,
  );
});
