# SECURITY_OWNER_ACTIONS.md

Fecha: 2026-12-04 (Final Security Closure)  
Rama: `security/hardening-2026-12`  

Solo acciones **humanas** reales. El código ya cerró Zod High, Excel OOXML, gate local, migración 011 en disposable, y privilegios en disposable.

| # | Prioridad | Acción exacta | Evidencia | Estado |
|---|-----------|---------------|-----------|--------|
| 1 | P0 | Rotar secretos **solo si** el escaneo/historial muestra compromiso real (Neon, Clerk, SMTP, pagos, GCS, webhooks) | Checklist firmado sin valores | Pendiente evidencia |
| 2 | P0 | Neon: ejecutar `docs/security/sql/verify_app_role.sql` (y opcional `audit_db_privileges.sql`) read-only; confirmar `status=PASS` / no SUPERUSER/BYPASSRLS | Una fila `PASS` | Pendiente |
| 3 | P0 | Staging: backup → aplicar `011_cart_access_token.sql` → deploy API+SPA → smoke cart token | Columna poblada + smoke | Pendiente |
| 4 | P1 | Replit/CDN: configurar headers documento iguales a `serve-prod.mjs` / `public/_headers` (static ignore `_headers`) | DevTools response headers | Pendiente |
| 5 | P1 | Clerk MFA para admin/operations | MFA enforced | Pendiente |
| 6 | P1 | Autorizar push/PR para verificar `.github/workflows/security-ci.yml` en GitHub Actions | Run URL PASS | **NOT VERIFIED** remoto |
| 7 | P1 | GCS IAM: bucket no público; solo SA signed URLs | IAM review | Pendiente |
| 8 | P2 | Confirmar `INITIAL_ADMIN_EMAIL` solo en Secrets (ausente = fail-safe sin auto-promoción) | Variable o decisión documentada | Pendiente |

## Ya cerrado en código (no repetir)

- Zod catalog ≥4.6.7 + Orval v4; allowlist High vacía.
- Excel admin restaurado con OOXML interno (`admin-xlsx.ts`); CSV permanece.
- `pnpm security:release-gate` + scripts preflight/secret-scan.
- Migración 011 + privilege provision/grant/verify en Postgres disposable.
- Dual-instance rate-limit + authz/cart integration ampliada.
- `serve-prod.mjs` + `smoke:headers`.
