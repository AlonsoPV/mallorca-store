# Propuesta de Reconciliación Manual de Pedidos Históricos PayPal Sandbox

Este documento describe el procedimiento operativo **separado del despliegue de código** para inspeccionar y reconciliar pedidos creados antes de la corrección crítica (por ejemplo `b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8`) cuyo `payment_link_url` apunta a `https://www.sandbox.paypal.com/...`.

## Reglas de seguridad

1. **No reintentar ni capturar** IDs nacidos en Sandbox contra `api-m.paypal.com` (Live). El backend ahora los bloquea automáticamente con `409 PAYMENT_ENVIRONMENT_MISMATCH`.
2. **No borrar ni alterar destructivamente** las filas históricas de `orders`, `order_payments` o `order_audit_logs`; conservar la trazabilidad forense.
3. **No asumir cobro real** a partir de sesiones `processing` que redirigieron a `sandbox.paypal.com`: PayPal Sandbox no transfiere dinero real.

## Paso 1 — Inspección READ-ONLY en base de datos

Ejecutar en una sesión `READ ONLY` contra Neon / Postgres productivo:

```sql
-- 1) Inspeccionar el pedido puntual y todos los afectados con URLs Sandbox
SELECT
  o.id,
  o.order_number,
  o.status,
  o.payment_status,
  o.payment_method,
  o.total,
  o.amount_paid,
  o.payment_reference,
  o.payment_link_url,
  o.inventory_committed_at,
  o.created_at
FROM orders o
WHERE o.id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
   OR o.payment_link_url ILIKE '%sandbox.paypal.com%'
ORDER BY o.created_at DESC;

-- 2) Revisar intentos de pago asociados
SELECT
  op.id,
  op.order_id,
  op.provider,
  op.environment,
  op.status,
  op.amount,
  op.provider_checkout_id,
  op.provider_payment_id,
  op.created_at,
  op.paid_at
FROM order_payments op
WHERE op.order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
   OR op.order_id IN (
     SELECT id FROM orders WHERE payment_link_url ILIKE '%sandbox.paypal.com%'
   )
ORDER BY op.created_at DESC;

-- 3) Revisar reservas activas que puedan estar reteniendo inventario
SELECT
  ir.id,
  ir.order_id,
  ir.branch_product_id,
  ir.quantity,
  ir.status,
  ir.consumed_physical,
  ir.expires_at
FROM inventory_reservations ir
WHERE ir.order_id IN (
  SELECT id FROM orders WHERE payment_link_url ILIKE '%sandbox.paypal.com%'
);

-- 4) Revisar eventos webhook y auditoría
SELECT id, provider, event_key, order_id, outcome, created_at
FROM payment_events
WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
ORDER BY created_at DESC;

SELECT id, order_id, action, reason, payload, created_at
FROM order_audit_logs
WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
ORDER BY created_at DESC;

-- 5) Inspeccionar qué guarda payment_provider_settings (sin imprimir secretos descifrados)
SELECT
  provider,
  sandbox,
  public_key IS NOT NULL AS has_public_key,
  access_token_encrypted IS NOT NULL AS has_access_token,
  webhook_secret_encrypted IS NOT NULL AS has_webhook_secret,
  updated_at
FROM payment_provider_settings;
```

## Paso 2 — Decisión operativa por caso (con autorización del comercio)

Para cada pedido afectado (`payment_link_url` Sandbox y `payment_status IN ('unpaid', 'processing')`):

- **Escenario A — El cliente no completó pago real y ya no desea el pedido (o expiró su ventana):**
  1. Confirmar con el cliente que no hubo cargo en su cuenta real (PayPal Sandbox nunca genera cargos reales; de cualquier forma verificar que no exista un cobro paralelo por otro canal).
  2. Cancelar el pedido desde **Admin → Pedidos → Cancelar pedido** (esto registra auditoría `ORDER_CANCELLED` y libera `inventory_reservations` activas automáticamente sin alterar historial).

- **Escenario B — El cliente sí desea concretar el pedido:**
  1. Cancelar el pedido histórico contaminado en Sandbox (`Admin → Cancelar pedido`) dejando una nota interna con referencia al nuevo pedido, **o**
  2. Crear un pedido nuevo desde **Admin → Duplicar pedido** (`/admin/pedidos/nuevo?duplicateFrom=<id>`) con un método válido (Transferencia, Efectivo al recoger, Terminal o PayPal Live una vez certificado) y generar una nueva liga de pago limpia (`https://pasteleria-mallorca.mx/pedido/...`) **solo cuando corresponda**.
  3. Si el cliente pagó por fuera (transferencia o sucursal), registrar el pago manual (`Admin → Registrar pago`) indicando el método real (`TRANSFER`, `TERMINAL` o `CASH_ON_PICKUP`) y la referencia bancaria/terminal.

## Paso 3 — Limpieza de credenciales legacy en BD (cuando Replit Secrets tenga Live)

1. Abrir **Admin → Formas de pago** tras desplegar la corrección.
2. Si aparece la alerta *"Credenciales legacy en BD ignoradas"*, hacer clic en **"Limpiar respaldo en BD"** (`DELETE /api/admin/payment-providers/PAYPAL`), que elimina la fila antigua de `payment_provider_settings` sin afectar órdenes históricas.
