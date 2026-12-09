# Diagnóstico — Resumen financiero + historial de notificaciones (admin)

Fecha: 2026-12-09

## Dinero

| Hecho | Detalle |
|-------|---------|
| Persistido | `order_payments.amount` (gross/order), `environment`, capture/checkout ids |
| **No** persistido | `seller_receivable_breakdown`, fee, net |
| Parsers | `paymentFromOrder` / `paymentFromCapture` solo leen `amount` |
| Inspect RO | `GET .../paypal-inspect` (nunca `/capture`) |
| Inseguro para inspect Live | `GET .../payment-link` (puede capturar APPROVED) |

## Correos

| Tipo | Persistencia | Admin UI |
|------|--------------|----------|
| Recibo storefront (customer/branch) | `order_email_jobs` + `send_payload` | No unificado |
| Payment-link invite | `payment_link_notifications` | Preview/send parcial |
| Paid / preparing / ready / cancelled / refund | **No implementados** | — |

Proveedor: Hostinger SMTP (+ Resend fallback).

## Alcance de este entregable

- Persistir breakdown PayPal real; sync RO; UI Resumen del pago.
- Historial unificado de notificaciones **existentes** + preview/resend seguro.
- **No** nuevas automatizaciones de ciclo de vida.
- **No** inventar comisión/neto con tasa fija ni ceros.

## Eventos futuros (NO activados)

`PAYMENT_CONFIRMED`, `ORDER_PREPARING`, `ORDER_READY_FOR_PICKUP`, `ORDER_CANCELLED`, `PAYMENT_REFUNDED`.
