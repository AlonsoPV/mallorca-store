# SECURITY_RELEASE_GATE.md

Fecha: 2026-12-04 (Final Security Closure)  
Rama: `security/hardening-2026-12`

Estados separados. Cumplir uno no implica el siguiente.

## Gate local

```bash
pnpm security:release-gate
```

Orquesta: preflight → frozen lock → secret scan → `pnpm audit --prod` → typecheck → unit (API+SPA) → integration → migration 011 → privilege verify → builds → `serve-prod` header smoke.

## Code review / merge técnico

| Criterio | Estado |
|----------|--------|
| Zod ≥4.6.6 + Orval v4 | PASS |
| OOXML Excel (sin SheetJS/ExcelJS High) | PASS |
| Unit + integration (authz/cart/rate-limit dual) | PASS (local disposable DB) |
| Migración 011 automatizada | PASS (disposable) |
| Privilegios app role (scripts + verify) | PASS (disposable) |
| Document CSP via `serve-prod.mjs` | PASS (local smoke) |
| `pnpm audit --prod` | **0 high/critical** |
| Workflow `security-ci.yml` | Alignado al gate; remoto **NOT VERIFIED** sin push |

**Dictamen code review / merge técnico: GO** si `security:release-gate` exit 0.

## Staging / producción externa

| Criterio | Estado |
|----------|--------|
| Migración `011` en Neon staging/prod | Ops pendiente |
| `verify_app_role.sql` en Neon | Ops pendiente (read-only) |
| Rotación secretos | Solo si evidencia; humana |
| Headers documento en Replit/CDN live | NOT VERIFIED (static serve) |
| CI GitHub run | NOT VERIFIED sin push autorizado |

**Dictamen staging/prod externo: CONDITIONAL / NO-GO** solo por secretos / Neon / hosting live / push CI — no por bloqueos de código evitables.
