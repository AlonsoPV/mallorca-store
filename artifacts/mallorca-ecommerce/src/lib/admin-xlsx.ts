/**
 * Minimal single-sheet OOXML (.xlsx) for admin product import/export.
 * No SheetJS/ExcelJS. First sheet only; no formula evaluation.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLS = 200;

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1;
  }
  return ~c >>> 0;
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function encodeUtf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function zipStore(files: Record<string, string | Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encodeUtf8(name);
    const data = typeof content === "string" ? encodeUtf8(content) : content;
    const crc = crc32(data);
    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
      data,
    ]);
    const central = concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      nameBytes,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralDir = concat(centrals);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(centrals.length),
    u16(centrals.length),
    u32(centralDir.length),
    u32(offset),
    u16(0),
  ]);
  return concat([...locals, centralDir, end]);
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function sanitizeCellForExport(value: unknown): string {
  const raw = String(value ?? "");
  if (/^[=+\-@]/.test(raw)) return `'${raw}`;
  return raw;
}

function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function matrixToXlsxBytes(matrix: string[][], sheetName = "Productos"): Uint8Array {
  if (matrix.length > MAX_ROWS) throw new Error(`Demasiadas filas (máx ${MAX_ROWS}).`);
  if (matrix.some((row) => row.length > MAX_COLS)) {
    throw new Error(`Demasiadas columnas (máx ${MAX_COLS}).`);
  }
  const safeName = sheetName.replace(/[\\/*?:\[\]]/g, "_").slice(0, 31) || "Sheet1";
  const rowsXml = matrix
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${colName(c)}${r + 1}`;
          const v = xmlEscape(sanitizeCellForExport(cell));
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${v}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEscape(safeName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
  return zipStore({
    "[Content_Types].xml": contentTypes,
    "_rels/.rels": rootRels,
    "xl/workbook.xml": workbook,
    "xl/_rels/workbook.xml.rels": workbookRels,
    "xl/worksheets/sheet1.xml": sheet,
  });
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    const texts = [...(m[1] ?? "").matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gi)].map((x) =>
      decodeXml(x[1] ?? ""),
    );
    out.push(texts.join(""));
  }
  return out;
}

function parseInlineSheet(xml: string): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml))) {
    if (rows.length >= MAX_ROWS) throw new Error(`Demasiadas filas (máx ${MAX_ROWS}).`);
    const rowXml = rowMatch[1] ?? "";
    const cells: { col: number; value: string }[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowXml))) {
      const attrs = cellMatch[1] ?? cellMatch[3] ?? "";
      const body = cellMatch[2] ?? "";
      const ref = /r="([A-Z]+)(\d+)"/i.exec(attrs);
      const colLetters = ref?.[1] ?? "A";
      let col = 0;
      for (const ch of colLetters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
      col -= 1;
      if (col >= MAX_COLS) throw new Error(`Demasiadas columnas (máx ${MAX_COLS}).`);
      const t = /t="([^"]+)"/.exec(attrs)?.[1];
      let value = "";
      if (t === "inlineStr" || t === "str") {
        const tMatch = /<t[^>]*>([\s\S]*?)<\/t>/i.exec(body);
        value = decodeXml(tMatch?.[1] ?? "");
      } else if (t === "s") {
        const vMatch = /<v>([\s\S]*?)<\/v>/i.exec(body);
        value = `__SST__${(vMatch?.[1] ?? "").trim()}`;
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/i.exec(body);
        value = decodeXml(vMatch?.[1] ?? "");
      }
      if (/<f[\s>]/.test(body) && !/<v>/.test(body)) value = "";
      cells.push({ col, value });
    }
    const width = cells.reduce((m, c) => Math.max(m, c.col + 1), 0);
    const row = Array.from({ length: width }, () => "");
    for (const c of cells) row[c.col] = c.value;
    rows.push(row);
  }
  return rows;
}

function asBlobPart(data: Uint8Array): BlobPart {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const stream = new Blob([asBlobPart(data)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const zlib = await import("node:zlib");
  return zlib.inflateRawSync(data);
}

async function unzipAll(buf: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Map<string, Uint8Array>();
  let i = 0;
  while (i + 30 <= buf.length) {
    const sig = view.getUint32(i, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(i + 8, true);
    const flags = view.getUint16(i + 6, true);
    const compSize = view.getUint32(i + 18, true);
    const nameLen = view.getUint16(i + 26, true);
    const extraLen = view.getUint16(i + 28, true);
    const name = new TextDecoder().decode(buf.subarray(i + 30, i + 30 + nameLen));
    const dataStart = i + 30 + nameLen + extraLen;
    if (flags & 0x08) {
      throw new Error("XLSX con data descriptor no soportado. Guarda una copia nueva desde Excel.");
    }
    const data = buf.subarray(dataStart, dataStart + compSize);
    const key = name.replace(/\\/g, "/");
    if (method === 0) out.set(key, data.slice());
    else if (method === 8) out.set(key, await inflateRaw(data));
    else throw new Error(`Compresión ZIP ${method} no soportada.`);
    i = dataStart + compSize;
  }
  return out;
}

export async function parseXlsxFirstSheet(buffer: ArrayBuffer | Uint8Array): Promise<string[][]> {
  const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (buf.byteLength > MAX_BYTES) {
    throw new Error(`Archivo demasiado grande (máx ${MAX_BYTES / 1024 / 1024}MB).`);
  }
  if (buf.byteLength < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error("No es un archivo XLSX válido.");
  }
  const entries = await unzipAll(buf);
  const sheetPath =
    [...entries.keys()].find((k) => /xl\/worksheets\/sheet1\.xml$/i.test(k)) ??
    [...entries.keys()].find((k) => /xl\/worksheets\/[^/]+\.xml$/i.test(k));
  if (!sheetPath) throw new Error("El archivo no contiene hojas.");
  const sheetXml = new TextDecoder().decode(entries.get(sheetPath)!);
  const sstPath = [...entries.keys()].find((k) => /xl\/sharedStrings\.xml$/i.test(k));
  const sst = sstPath ? parseSharedStrings(new TextDecoder().decode(entries.get(sstPath)!)) : [];
  return parseInlineSheet(sheetXml).map((row) =>
    row.map((cell) => {
      const m = /^__SST__(\d+)$/.exec(cell);
      if (!m) return cell;
      return sst[Number(m[1])] ?? "";
    }),
  );
}

export function matrixToCsv(matrix: string[][]): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return matrix.map((row) => row.map((c) => esc(String(c ?? ""))).join(",")).join("\n");
}

export function csvToMatrix(csv: string): string[][] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.length > 0);
  return lines.map((line) => {
    const cells: string[] = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ",") {
        cells.push(cur);
        cur = "";
      } else cur += ch;
    }
    cells.push(cur);
    return cells;
  });
}

export function downloadBytes(filename: string, bytes: Uint8Array, mime: string) {
  const blob = new Blob([asBlobPart(bytes)], { type: mime });
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(href);
}

export function downloadXlsx(filename: string, matrix: string[][]) {
  const bytes = matrixToXlsxBytes(matrix);
  downloadBytes(
    filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`,
    bytes,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}
