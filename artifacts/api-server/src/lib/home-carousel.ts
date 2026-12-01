import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
]);
export const MAX_CAROUSEL_IMAGE_BYTES = 6 * 1024 * 1024;

export interface HomeCarouselSlideMeta {
  id: number;
  alt: string;
  fileName: string;
  contentType: string;
  sortOrder: number;
  createdAt: string;
  src: string;
}

let tableEnsured = false;

async function ensureHomeCarouselTable(): Promise<void> {
  if (tableEnsured) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS home_carousel_slides (
      id SERIAL PRIMARY KEY,
      alt TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      file_data BYTEA NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  tableEnsured = true;
}

function toMeta(row: Record<string, unknown>): HomeCarouselSlideMeta {
  const id = Number(row.id);
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : String(row.created_at || new Date().toISOString());
  return {
    id,
    alt: String(row.alt ?? ""),
    fileName: String(row.file_name ?? `slide-${id}.webp`),
    contentType: String(row.content_type ?? "image/webp"),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt,
    src: `/api/carousel/${id}/image?v=${encodeURIComponent(createdAt)}`,
  };
}

export async function listHomeCarouselSlides(): Promise<HomeCarouselSlideMeta[]> {
  await ensureHomeCarouselTable();
  const result = await db.execute(sql`
    SELECT id, alt, file_name, content_type, sort_order, created_at
    FROM home_carousel_slides
    ORDER BY sort_order ASC, id ASC
  `);
  return (result.rows as Record<string, unknown>[]).map(toMeta);
}

export async function readHomeCarouselImage(
  id: number,
): Promise<{ data: Buffer; contentType: string } | null> {
  await ensureHomeCarouselTable();
  const result = await db.execute(sql`
    SELECT file_data, content_type
    FROM home_carousel_slides
    WHERE id = ${id}
    LIMIT 1
  `);
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row || !row.file_data) return null;
  const data = Buffer.isBuffer(row.file_data)
    ? row.file_data
    : Buffer.from(row.file_data as Uint8Array);
  return {
    data,
    contentType: String(row.content_type || "image/webp"),
  };
}

export function decodeCarouselImage(
  dataBase64: string,
  contentType: string,
): { buffer: Buffer; contentType: string } | { error: string } {
  const cleanType = contentType.trim().toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.has(cleanType)) {
    return { error: "Formato no soportado. Usa JPG, PNG, WebP o AVIF." };
  }
  const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, "").trim();
  const buffer = Buffer.from(cleanB64, "base64");
  if (!buffer.length) {
    return { error: "La imagen está vacía." };
  }
  if (buffer.length > MAX_CAROUSEL_IMAGE_BYTES) {
    return { error: "La imagen supera el límite de 6 MB." };
  }
  return { buffer, contentType: cleanType };
}

export async function createHomeCarouselSlide(input: {
  alt: string;
  fileName: string;
  contentType: string;
  data: Buffer;
}): Promise<HomeCarouselSlideMeta> {
  await ensureHomeCarouselTable();
  const maxRes = await db.execute(sql`
    SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM home_carousel_slides
  `);
  const nextOrder = Number((maxRes.rows[0] as Record<string, unknown>)?.max_order ?? -1) + 1;
  const inserted = await db.execute(sql`
    INSERT INTO home_carousel_slides (alt, file_name, content_type, file_data, sort_order)
    VALUES (${input.alt}, ${input.fileName}, ${input.contentType}, ${input.data}, ${nextOrder})
    RETURNING id, alt, file_name, content_type, sort_order, created_at
  `);
  return toMeta(inserted.rows[0] as Record<string, unknown>);
}

export async function updateHomeCarouselSlide(
  id: number,
  alt: string,
): Promise<HomeCarouselSlideMeta | null> {
  await ensureHomeCarouselTable();
  const updated = await db.execute(sql`
    UPDATE home_carousel_slides
    SET alt = ${alt}
    WHERE id = ${id}
    RETURNING id, alt, file_name, content_type, sort_order, created_at
  `);
  const row = updated.rows[0] as Record<string, unknown> | undefined;
  return row ? toMeta(row) : null;
}

export async function reorderHomeCarouselSlides(ids: number[]): Promise<HomeCarouselSlideMeta[]> {
  await ensureHomeCarouselTable();
  for (let i = 0; i < ids.length; i++) {
    await db.execute(sql`
      UPDATE home_carousel_slides SET sort_order = ${i} WHERE id = ${ids[i]}
    `);
  }
  return listHomeCarouselSlides();
}

export async function deleteHomeCarouselSlide(id: number): Promise<boolean> {
  await ensureHomeCarouselTable();
  const deleted = await db.execute(sql`
    DELETE FROM home_carousel_slides WHERE id = ${id} RETURNING id
  `);
  return deleted.rows.length > 0;
}
