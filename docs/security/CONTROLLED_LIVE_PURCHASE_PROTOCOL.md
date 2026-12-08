# Protocolo — Compra comercial controlada (recolección + PayPal Live)

**NO EJECUTAR** sin autorización explícita del comercio.

## Precondiciones (todas obligatorias)

1. Producción publicada en commit ≥ `ee5d1e4` (verificar: `GET .../paypal-inspect` ≠ `Cannot GET`).
2. Migración 015 aplicada (tabla jobs + índices válidos; ver `MIGRATION_015_APPLY_PROCEDURE.md`).
3. Admin Formas de pago: PayPal Live + Secrets + webhook (sin toggles).
4. Histórico `M-E5B70F…` inspeccionado vía `paypal-inspect` y **bloqueado** para Confirmar/capturar a ciegas.
5. Stock ≥ 1 en sucursal de prueba; anotar `inventory` físico antes.
6. Cuenta PayPal Business / comprador Live autorizada para cargo pequeño.

## Escenario

- 1× panettone temporada (~$700 MXN) o el SKU de menor precio disponible.
- Fulfillment: **recolección** únicamente.
- Método: **PayPal Live** únicamente.

## Pasos y evidencia

| # | Paso | Evidencia esperada |
|---|------|--------------------|
| 1 | Crear pedido storefront | `order_number`, status pending/processing |
| 2 | Importe | Total = precio catálogo (+ fees 0 pickup) |
| 3 | Checkout PayPal | redirect `paypal.com` (no sandbox) |
| 4 | Pagar en Live | PayPal muestra capture COMPLETED |
| 5 | PayPal Business | Orden + capture id + monto MXN |
| 6 | Tienda financiera | `payment_status=paid`, `amount_paid`, `payment_reference`=capture id |
| 7 | Inventario | `inventory_committed_at` NOT NULL; stock −qty una vez; hold `committed` |
| 8 | Webhook/return | `payment_events` outcome `mark_paid` (o reconcile) |
| 9 | Correo | Recibo cliente/sucursal si SMTP activo |
| 10 | Admin UI | PayPal Pagado; **sin** “Efectivo por cobrar”; sin banner conciliación |

## Abort → NO-GO comercial

- URL sandbox / environment mismatch.
- Monto distinto tienda vs PayPal.
- `paid` con `inventory_committed_at` NULL y job no recupera en ≤2 min.
- Doble deducción de stock.
- Cualquier intento de capturar el histórico `OCD004327H634214W` durante la prueba.

## Post-prueba

Conservar: order id, PayPal capture id, timestamps, screenshots Admin + PayPal Business, inventario before/after.
