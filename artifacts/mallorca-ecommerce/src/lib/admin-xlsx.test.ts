import assert from "node:assert/strict";
import test from "node:test";
import {
  csvToMatrix,
  matrixToCsv,
  matrixToXlsxBytes,
  parseXlsxFirstSheet,
  sanitizeCellForExport,
} from "./admin-xlsx.ts";

test("sanitizeCellForExport prefixes formula-like cells", () => {
  assert.equal(sanitizeCellForExport("=1+1"), "'=1+1");
  assert.equal(sanitizeCellForExport("+cmd"), "'+cmd");
  assert.equal(sanitizeCellForExport("-2"), "'-2");
  assert.equal(sanitizeCellForExport("@sum"), "'@sum");
  assert.equal(sanitizeCellForExport("normal"), "normal");
});

test("xlsx round-trip preserves first-sheet matrix", async () => {
  const matrix = [
    ["sku", "name", "price", "note"],
    ["A-1", "Café", "12.5", "hola"],
    ["B-2", "=CMD", "3", "safe"],
  ];
  const bytes = matrixToXlsxBytes(matrix);
  assert.ok(bytes[0] === 0x50 && bytes[1] === 0x4b);
  const parsed = await parseXlsxFirstSheet(bytes);
  assert.deepEqual(parsed[0], matrix[0]);
  assert.equal(parsed[1]![0], "A-1");
  assert.equal(parsed[1]![1], "Café");
  assert.equal(parsed[2]![1], "'=CMD");
});

test("csv helpers round-trip quoted fields", () => {
  const matrix = [
    ["sku", "name"],
    ["1", 'a,"b"'],
  ];
  const csv = matrixToCsv(matrix);
  assert.deepEqual(csvToMatrix(csv), matrix);
});
