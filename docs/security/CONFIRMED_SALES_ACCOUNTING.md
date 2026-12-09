# Contabilización de ventas confirmadas

Fecha: 2026-12-09  
Estado: implementado en código — **sin despliegue automático**

## 1. Causa de las inconsistencias

Las métricas (`/admin/summary`, detalle de sucursal, `/admin/reports/branches`) sumaban `orders.total` de pedidos con `status <> 'cancelled'` **sin** exigir `payment_status` verificado, ambiente live ni evidencia de captura. Sandbox y checkouts sin pago inflaban “ventas”.

## 2. Archivos y consultas modificadas

| Área | Archivos |
|------|----------|
| Criterio puro | `artifacts/api-server/src/lib/sales/confirmed-sales-core.ts` |
| SQL + agregaciones | `confirmed-sales.ts`, `confirmed-sales-sql.ts` |
| Vista ops | `lib/db/migrations/017_confirmed_sales_view.sql` |
| APIs | `artifacts/api-server/src/routes/admin.ts` (summary, branch summary, reports, reconciliation) |
| Serialización | `order-serialize.ts`, `admin-order-serialize.ts` |
| Mock | `local-mock-server.mjs` |
| UI | `dashboard.tsx`, `reports.tsx`, `order-detail.tsx` |
| Contratos | `openapi.yaml`, `api-zod` / `api-client-react` schemas |
| Tests | `confirmed-sales.test.ts` |

## 3. Criterio financiero centralizado

`classifySale` / `CONFIRMED_SALE_PREDICATE`:

1. `payment_status ∈ {paid, refunded, partially_refunded}`
2. Gateway (PayPal/MP/…): `environment=live` + `paid_at` + capture/checkout id; sin sandbox URL
3. Manual (cash/terminal/transfer/…): `paid_at` presente; no sandbox
4. Fecha de ingreso: `coalesce(order_payments.paid_at, orders.paid_at)` (CDMX)
5. Bruto: `amount_paid` si > 0, si no `total` (1 fila pedido)
6. Neto: solo `net_amount` persistido; si falta → `netPending` (no inventar)
7. Sandbox / unpaid / processing / partially_paid / paid sin evidencia → **no** venta confirmada

## 4. Métricas corregidas

- `salesToday` / reportes `revenue` = **solo** ventas confirmadas
- Dashboard: bloque oportunidades (pendiente, verificación, conciliación, sandbox, potencial)
- Reportes/CSV: ticket, neto, `dateBasis=paid_at`
- Pedido admin: `saleClassification` + etiqueta

## 5. Resultados de pruebas

`confirmed-sales.test.ts` + serialize: **25/25 pass** (escenarios unpaid, processing, sin captura, COMPLETED live, sandbox, cancel±pago, refunds, cash, fee known/unknown, ticket/piezas, MP).

## 6. Comparación antes / después

| Antes | Después |
|-------|---------|
| Suma no cancelados por `scheduledStart`/`createdAt` | Solo cobros verificados por `paid_at` |
| Sandbox podía contar | Excluido |
| Sin neto/comisión | Neto solo si sincronizado |

Las cifras de “ventas” en dashboard **bajarán** (correcto).

## 7. Registros históricos excluidos

No se mutan estados. `GET /admin/reports/sales-reconciliation` lista inconsistencias (sandbox-as-paid, paid sin evidencia, completed sin pago, processing >24h, cancelados con cobro). Incluye búsqueda de **M-E5B70F2162349929** (snapshot previo: processing / Live / $0 de $700 — no es venta confirmada).

## 8. Riesgos pendientes

- Pedidos `paid` antiguos sin fila `order_payments` live → conciliacíón hasta evidencia
- Series históricas por `createdAt` vs `paid_at` no son comparables 1:1
- Vista `017` debe aplicarse manualmente en Postgres managed
- DST CDMX: límites de día anclados a offset `-06:00` documentado

## 9. Plan de despliegue y rollback

1. Aplicar `017_confirmed_sales_view.sql` (opcional ops)
2. Publicar API + front
3. Verificar dashboard vs SQL `v_confirmed_sales` / endpoint reconciliation
4. Rollback: revertir commit de métricas; estados de pago no se alteran

**No** desplegar sin autorización explícita.

## 10. Dictamen

**CONDITIONAL GO** para merge/código.

**NO-GO** automático a producción hasta:

1. Autorización de despliegue
2. Aplicación de migración de vista (si se usará en ops)
3. Revisión de una muestra de pedidos live post-deploy

Criterio de éxito del producto: *una venta solo existe en métricas cuando el pago está confirmado y verificado* — implementado en backend como única fuente.
