# SECURITY_TEST_REPORT.md

Fecha: 2026-12-04 (Final Security Closure)  
Entorno: Windows workstation + embedded-postgres disposable. CI remoto **NOT VERIFIED**.

## Pruebas

| Prueba | Comando | Resultado |
|--------|---------|-----------|
| Unit API | `pnpm --filter @workspace/api-server test:unit` | PASS |
| Unit SPA (+ admin-xlsx) | `pnpm --filter @workspace/mallorca-ecommerce test` | PASS |
| Integration | `pnpm --filter @workspace/api-server test:integration` | PASS (promotions + branch isolation expandida + cart + dual rate-limit) |
| Migration 011 | `pnpm --filter @workspace/api-server test:migration-011` | PASS |
| Privilege verify | `pnpm --filter @workspace/api-server test:privilege-verify` | PASS (`status=PASS`, DDL denied) |
| Header smoke | `pnpm --filter @workspace/mallorca-ecommerce smoke:headers` | PASS (CSP + frame-ancestors) |
| Audit prod | `pnpm audit --prod` | **0 known vulnerabilities** |
| Release gate | `pnpm security:release-gate` | Ver ejecución local |
| CI GitHub | `security-ci.yml` → mismo gate | **NOT VERIFIED** remoto |

## Matriz aislamiento (ampliada)

| Actor | Recurso | Resultado |
|-------|---------|-----------|
| Anónimo | sample `/api/admin/*` | 401 PASS |
| customer | alerts / export | 403 PASS |
| staff A | alerts?branchId=B | 403 PASS |
| staff A | customers search | scoped PASS |
| staff A | product B promotions | 403/404 PASS |
| guest | preview sin token | 404 PASS |
| guest | legacy null token → session mint | PASS |
| dual instances | shared DB rate limit | exactamente max 200 + resto 429 PASS |
