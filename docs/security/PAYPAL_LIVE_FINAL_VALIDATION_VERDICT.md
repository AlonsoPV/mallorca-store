# Validación final PayPal Live — Dictamen (2026-12-08)

## Resumen ejecutivo

**NO-GO comercial.**  
**CONDITIONAL GO operativo** solo tras: (1) Republish `ee5d1e4`, (2) aplicar migración 015, (3) `paypal-inspect` Live del histórico, (4) compra controlada autorizada.  
**GO técnico** del código en repo (`ee5d1e4`, tests 195+39) se mantiene, pero **no está publicado**.

---

## 1. Commit y despliegue

| Fuente | Commit / estado |
|--------|-----------------|
| Repo local + `origin/main` | `ee5d1e4` — Describe el cambio (fixes inventario + inspect + UI) |
| Replit Live (UI 2026-12-08 ~12:06) | Publicado ~2h antes; agente/workspace refería **`466dee5`** (Heal carts) |
| Producción `pasteleria-mallorca.mx` | **Sin** ruta `paypal-inspect` → `Cannot GET .../paypal-inspect` |
| Producción UI agenda | Sigue mostrando **“Efectivo · $700 por cobrar”** en PayPal processing |

Conclusión: **publicado ≠ ee5d1e4**. Hace falta pull + **Republish** explícito.

## 2. Preflight producción (READ-ONLY)

| Check | Resultado |
|-------|-----------|
| `GET /api/healthz` | PASS `{"status":"ok"}` |
| Payment methods pickup Lomas/Reforma (`branchId=1|2`) | PASS solo PayPal (re-check 2026-12-08) |
| Payment methods delivery | PASS `[]` |
| Admin Formas de pago | PASS (sesión previa): PayPal **Live**, replit_secrets, webhook OK; cash/MP inactivos; delivery OFF |
| Neon SQL duplicados / backup | **No ejecutado** (sin `DATABASE_URL` en agente) — SQL listo en `MIGRATION_015_APPLY_PROCEDURE.md` |
| paypal-inspect autenticado | **FAIL** ruta ausente (`Cannot GET`); sin sesión → 401 |

## 3. Migración 015

| Ítem | Estado |
|------|--------|
| Revisión SQL / idempotencia | PASS (documentado) |
| Riesgo índice `order_payments_provider_payment_unique` | ALTO si hay duplicados |
| Aplicada en Neon | **NO** (sin autorización; publish no la corre) |
| Procedimiento apply/rollback | `docs/security/MIGRATION_015_APPLY_PROCEDURE.md` |

## 4. Histórico M-E5B70F2162349929

| Campo tienda (Admin RO) | Valor 2026-12-08 |
|-------------------------|-----------------|
| UUID | `b7ef19ee-b07f-4d56-9b11-6fbecc4a98c8` |
| Método / Estado | PayPal / **PROCESANDO** |
| Total / Pagado / Pendiente | $700 / $0 / $700 |
| Checkout / Ref | `OCD004327H634214W` |
| Ambiente | **LIVE** |
| Enlace vigente | hasta 10 dic 12:35 a.m. |
| Lista | Anomalía **Efectivo · $700 por cobrar** (código viejo) |

| PayPal Live GET | Resultado |
|-----------------|-----------|
| Via `paypal-inspect` | **Bloqueado** — endpoint no publicado |
| Via Developer dashboard | Sesión login requerida; **no** se inició sesión ni se capturó |
| Conclusión financiera | **Insuficiente evidencia de captura COMPLETED** → pedido permanece **bloqueado** para Confirmar/capturar |

No se llamó capture/refund/cancel. No se cerró el pedido.

## 5. Validación código publicado (Fase 4)

| Corrección esperada (ee5d1e4) | En producción ahora |
|-------------------------------|---------------------|
| Persistencia captura + SAVEPOINT | No verificable (código viejo) |
| Job durable inventario | No (sin 015 / sin worker nuevo) |
| Bloqueo 409 preparación | No desplegado |
| paypal-inspect RO | **Ausente** |
| UI sin falso Efectivo | **FAIL** — bug visible |
| payment-methods pickup-only PayPal | PASS |

## 6. Protocolo compra controlada

Documentado en `docs/security/CONTROLLED_LIVE_PURCHASE_PROTOCOL.md`.  
**No ejecutado.**

## 7. Plan de publicación (orden recomendado)

1. Neon: preflight duplicados READ ONLY → aplicar **015** (con OK).
2. Replit: sync `main` a **`ee5d1e4`** → **Republish** → verificar `paypal-inspect` responde (no Cannot GET).
3. Smoke RO: healthz, payment-methods, Formas de pago Live, agenda sin Efectivo en PayPal processing.
4. `paypal-inspect` sobre M-E5B70F → registrar matriz; mantener bloqueo financiero si no COMPLETED.
5. Con OK explícito: compra controlada (protocolo).
6. Solo entonces considerar **GO comercial**.

## 8. Rollback

- Replit: republish commit previo (`466dee5`) si regresión.
- Neon: `DROP INDEX IF EXISTS order_payments_provider_payment_unique;` (tabla jobs aditiva preferible conservar).
- No revertir filas de pagos/pedidos históricos.

## 9. Riesgos restantes

1. Producción desfasada respecto a GitHub.
2. 015 no aplicada; índice único puede fallar por duplicados.
3. Histórico LIVE processing sin verdad PayPal GET.
4. Staff puede “Confirmar pago” / Registrar pago sobre histórico (UI vieja).
5. GO comercial sin evidencia de compra Live completa.

## 10. Dictamen

| Ámbito | Dictamen |
|--------|----------|
| Técnico (repo `ee5d1e4`) | **GO** |
| Operativo (prod hoy) | **CONDITIONAL GO** — requiere republish + 015 + inspect |
| Comercial recolección+PayPal Live | **NO-GO** |
| Entrega / otros métodos | **NO-GO** (fuera de alcance; delivery off) |
| Auto-cierre histórico | **NO-GO** |
