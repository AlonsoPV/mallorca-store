# Procedimiento — Migración 015 `inventory_commit_jobs`

Archivo fuente: `lib/db/migrations/015_inventory_commit_jobs.sql`

**Estado (2026-12-08):** NO APLICADA en producción vía publish.  
`ensureCriticalSchema` en código `ee5d1e4` crea tabla + índices de jobs al boot, pero **no** el índice único `order_payments_provider_payment_unique`.  
Producción publicada ≈ `466dee5` → ni ensure 015 ni endpoint inspect existen aún.

## Idempotencia

| Objeto | Sentencia | Idempotente |
|--------|-----------|-------------|
| Tabla `inventory_commit_jobs` | `CREATE TABLE IF NOT EXISTS` | Sí |
| `inventory_commit_jobs_order_unique` | `CREATE UNIQUE INDEX IF NOT EXISTS` | Sí |
| `inventory_commit_jobs_due_idx` | `CREATE INDEX IF NOT EXISTS` | Sí |
| `order_payments_provider_payment_unique` | `CREATE UNIQUE INDEX IF NOT EXISTS` | Sí, **falla** si hay duplicados |

## Preflight READ ONLY (obligatorio)

```sql
BEGIN TRANSACTION READ ONLY;

-- 1) ¿Ya existe la tabla?
SELECT to_regclass('public.inventory_commit_jobs') AS jobs_table;

-- 2) Índices actuales
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename IN ('inventory_commit_jobs', 'order_payments')
  AND indexname LIKE '%payment%' OR indexname LIKE 'inventory_commit%'
ORDER BY 1;

-- 3) Bloqueador del índice único en order_payments
SELECT provider, provider_payment_id, count(*) AS n, array_agg(id ORDER BY id) AS ids
FROM order_payments
WHERE provider IS NOT NULL
  AND provider_payment_id IS NOT NULL
  AND btrim(provider_payment_id) <> ''
GROUP BY 1, 2
HAVING count(*) > 1;

COMMIT;
```

Si el query (3) devuelve filas: **reconciliar manualmente** antes de aplicar (no borrar a ciegas).

## Aplicación (solo con autorización explícita)

1. Confirmar backup/PITR Neon.
2. Publicar/deploy código `ee5d1e4` (o posterior) **o** aplicar SQL primero — preferible SQL antes o junto al republish.
3. Ventana de bajo tráfico.
4. Ejecutar:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Pegar íntegro: lib/db/migrations/015_inventory_commit_jobs.sql

COMMIT;
```

5. Verificar:

```sql
SELECT indexname, indexdef FROM pg_indexes
WHERE indexname IN (
  'inventory_commit_jobs_order_unique',
  'inventory_commit_jobs_due_idx',
  'order_payments_provider_payment_unique'
);

SELECT i.indisvalid, c.relname
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname IN (
  'inventory_commit_jobs_order_unique',
  'inventory_commit_jobs_due_idx',
  'order_payments_provider_payment_unique'
);
```

## Rollback DDL

```sql
DROP INDEX IF EXISTS order_payments_provider_payment_unique;
-- Opcional solo si la tabla nunca tuvo jobs útiles:
-- DROP TABLE IF EXISTS inventory_commit_jobs;
```

Preferir dejar la tabla aditiva; el índice único es lo más sensible a revertir.

## Riesgos

- Lock breve en `order_payments` al crear el unique index.
- Duplicados históricos (checkout id reutilizado en `provider_payment_id`) bloquean el apply.
- Publish Replit **no** ejecuta este SQL automáticamente.
