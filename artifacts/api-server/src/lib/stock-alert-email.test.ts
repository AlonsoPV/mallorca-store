import assert from "node:assert/strict";
import test from "node:test";
import { buildStockAlertEmail } from "../../stock-alert-email.mjs";

test("buildStockAlertEmail includes product, branch and admin link", () => {
  const email = buildStockAlertEmail({
    branchName: "Mallorca Reforma",
    productName: "Panettone",
    alertType: "LOW_STOCK",
    message: "Panettone tiene stock bajo en Mallorca Reforma.",
    availableStock: 2,
    alertUrl: "https://pasteleria-mallorca.mx/admin/alertas?branchId=2",
  });
  assert.match(email.subject, /Stock bajo/);
  assert.match(email.subject, /Panettone/);
  assert.match(email.html, /Mallorca Reforma/);
  assert.match(email.html, /Disponible: 2/);
  assert.match(email.html, /admin\/alertas\?branchId=2/);
  assert.match(email.text, /Stock bajo/);
});
