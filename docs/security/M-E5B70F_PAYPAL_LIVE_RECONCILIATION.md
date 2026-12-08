# Conciliación READ-ONLY — M-E5B70F2162349929

Pedido: `M-E5B70F2162349929`  
UUID: `b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8`  
Checkout PayPal: `OCD004327H634214W`

## Reglas

- Solo lecturas: Neon `READ ONLY` + PayPal `GET /v2/checkout/orders/{id}`.
- **Nunca** llamar `/capture`, refund, cancel ni auto-cerrar el pedido.
- **No** usar `GET /api/admin/orders/:id/payment-link` en Live (puede capturar `APPROVED`).
- Usar `GET /api/admin/orders/:id/paypal-inspect` (capture-safe) o curl OAuth+GET.

## Evidencia Admin ya observada (2026-12-08)

| Campo tienda | Valor |
|---|---|
| Método | PayPal |
| Estado pago | PROCESANDO |
| Total / Pagado / Pendiente | $700 / $0 / $700 |
| Ref / Checkout | `OCD004327H634214W` |
| Ambiente pasarela | **LIVE** |
| Enlace vigente hasta | 10 dic 12:35 a.m. |
| Fulfillment UI | Confirmado (con pago pendiente) |
| Anomalía lista (prod ≈ `466dee5`) | “Efectivo · $700 por cobrar” — fix en repo `ee5d1e4`, **aún no publicado** |

## Estado inspect PayPal (validación final)

| Vía | Resultado 2026-12-08 |
|---|---|
| `GET .../paypal-inspect` sin sesión | `401 Unauthorized` (auth antes de ruta; no discrimina) |
| `GET .../paypal-inspect` con sesión admin (sesión previa) | **`Cannot GET`** → ruta **ausente** en commit publicado |
| OAuth + `GET api-m.paypal.com/.../OCD004327H634214W` | No ejecutado (sin login/secrets en agente) |
| Captura / refund / cancel / Confirmar pago | **No** invocados |
| Dictamen financiero | **Insuficiente evidencia COMPLETED** → pedido **bloqueado**; no auto-cierre |

## Neon (ejecutar en sesión READ ONLY)

```sql
BEGIN TRANSACTION READ ONLY;

SELECT id, order_number, status, payment_status, payment_method,
       total, amount_paid, payment_reference, payment_link_url,
       paid_at, inventory_committed_at, created_at, updated_at
FROM orders
WHERE order_number = 'M-E5B70F2162349929'
   OR id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8';

SELECT id, order_id, provider, environment, status, amount,
       provider_checkout_id, provider_payment_id, created_at, paid_at
FROM order_payments
WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
   OR provider_checkout_id = 'OCD004327H634214W'
ORDER BY created_at DESC;

SELECT id, provider, event_key, order_id, outcome, created_at
FROM payment_events
WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8'
ORDER BY created_at DESC;

SELECT id, order_id, branch_product_id, quantity, status, consumed_physical, expires_at
FROM inventory_reservations
WHERE order_id = 'b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8';

COMMIT;
```

## PayPal Live GET (capture-safe)

1. Admin autenticado: `GET /api/admin/orders/b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8/paypal-inspect`
2. O manual: OAuth token contra `api-m.paypal.com` +  
   `GET https://api-m.paypal.com/v2/checkout/orders/OCD004327H634214W`

Registrar: `status`, captures[], capture id, amount, currency.

## Matriz de decisión (sin auto-cierre)

| PayPal | Tienda | Acción operativa (manual) |
|---|---|---|
| COMPLETED + capture | processing / $0 | Conciliar: marcar pagado solo con evidencia + commit inventario / registrar captura |
| APPROVED sin capture | processing | **No capturar desde tools**; cliente puede completar o cancelar pedido |
| CREATED / void / inexistente | processing | Cancelar pedido + liberar holds **o** duplicar pedido limpio |
| Sandbox URL / env mismatch | cualquier | Seguir `PAYPAL_HISTORICAL_RECONCILIATION.md` |

## Alternativas seguras si no hay pago completado

1. Cancelar pedido desde Admin (libera reservas; conserva auditoría).
2. Duplicar pedido + nueva liga Live limpia.
3. Si pagó por fuera: Registrar pago manual (Transferencia/Efectivo/Terminal) con referencia verificada.

**No** pulsar “Confirmar pago” a ciegas.
