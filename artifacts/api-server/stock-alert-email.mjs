const TYPE_LABEL = {
  LOW_STOCK: "Stock bajo",
  CRITICAL_STOCK: "Stock crítico",
  OUT_OF_STOCK: "Agotado",
  INVENTORY_REVIEW: "Revisión de inventario",
  RESTOCK_REQUEST: "Solicitud de reposición",
  INVENTORY_MISMATCH: "Descuadre de inventario",
  CUSTOM: "Alerta de inventario",
};

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Pure email body builder for stock alerts (shared by API + tests). */
export function buildStockAlertEmail(input) {
  const typeLabel = TYPE_LABEL[input.alertType] ?? input.alertType;
  const stockLine =
    input.availableStock == null || input.availableStock === undefined
      ? ""
      : `Disponible: ${input.availableStock}<br/>`;
  const subject = `[Stock] ${typeLabel}: ${input.productName} · ${input.branchName}`;
  const html = `<!doctype html>
<html><body style="font-family:Georgia,serif;color:#2a1f18;line-height:1.5">
  <p style="letter-spacing:.18em;text-transform:uppercase;font-size:11px;color:#8a6f5c">Pastelería Mallorca · Alertas de stock</p>
  <h1 style="font-size:22px;margin:8px 0 16px">${escapeHtml(typeLabel)}</h1>
  <p><strong>Sucursal:</strong> ${escapeHtml(input.branchName)}<br/>
  <strong>Producto:</strong> ${escapeHtml(input.productName)}<br/>
  ${stockLine}
  </p>
  <p>${escapeHtml(input.message)}</p>
  <p><a href="${escapeHtml(input.alertUrl)}" style="color:#8b1e1e">Abrir alertas en admin</a></p>
</body></html>`;
  const text = [
    `Alerta de stock: ${typeLabel}`,
    `Sucursal: ${input.branchName}`,
    `Producto: ${input.productName}`,
    input.availableStock == null || input.availableStock === undefined
      ? null
      : `Disponible: ${input.availableStock}`,
    input.message,
    input.alertUrl,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, html, text };
}
