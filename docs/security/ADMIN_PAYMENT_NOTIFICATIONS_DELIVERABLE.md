# Entregable — Resumen financiero + historial de notificaciones

Fecha: 2026-12-09

## Dictamen

| Ámbito | Resultado |
|--------|-----------|
| Técnico (fee/neto RO + historial correos existentes) | **GO** (tras aplicar migración 016 + deploy código) |
| Nuevas automatizaciones email ciclo de vida | **NO-GO** (no activadas) |
| Neto confirmado sin breakdown PayPal | **NO-GO** (UI: Pendiente / No disponible) |
| Deploy automático / cobros | **NO** ejecutados |

## Archivos clave

- Migración: `lib/db/migrations/016_order_payment_receivable.sql`
- Schema: `lib/db/src/schema/commerce.ts`
- Ensure boot: `artifacts/api-server/src/lib/ensure-critical-schema.ts`
- Parse: `artifacts/api-server/src/lib/payments/gateways/receivable-breakdown.ts`
- PayPal + settle: `paypal.ts`, `session.ts`
- Sync API: `paypal-finance-sync.ts` + `POST .../paypal-finance-sync`
- Notificaciones: `order-notifications.ts` + GET/preview/resend
- UI: `artifacts/mallorca-ecommerce/src/pages/admin/order-detail.tsx`
- Diagnóstico: `ADMIN_PAYMENT_AND_NOTIFICATIONS_DIAGNOSIS.md`

## Modelos

`order_payments`: `gross_amount`, `paypal_fee`, `net_amount`, `fee_currency`, `receivable_breakdown`, `receivable_synced_at`, `receivable_source` (`settle`|`admin_sync`).

Historial unifica `order_email_jobs` + `payment_link_notifications` (solo tipos implementados).

## UI

- **Resumen del pago**: total, capturado, comisión, neto, moneda, método, estado, txn id, sync PayPal.
- **Correos y notificaciones**: lista cronológica, Ver (iframe sandbox), Reenviar con confirmación.

## Pruebas

- Unit: `receivable-breakdown.test.ts` + serialize fee/net.
- `pnpm --filter @workspace/api-server run test:unit` (excl. DB-coupled notification import).

## Deploy / rollback

1. Aplicar SQL 016 (o confiar en ensureCriticalSchema al boot).
2. Publicar API + ecommerce.
3. Rollback: ocultar UI; `DROP COLUMN` fee fields opcional; no revertir payment_status.

## Pendientes

- Activar emails `PAYMENT_CONFIRMED` / preparing / ready / cancelled / refund (producto).
- Delivery webhooks de correo (hoy: “Aceptado por proveedor”, no “Entregado”).
- Filas de reembolso con montos PayPal (API refund no implementada).
