# SECURITY_PATCHES.md

Rama: `security/hardening-2026-12`  
Actualizado: 2026-12-04 Final Security Closure

## Final closure

### Zod
- Catalog `zod: ^4.6.7`; Orval `version: 4`; imports unificados a `from "zod"`.
- Regresión `.max()` early-reject; `publicValidationError` conservado.

### Excel
- `artifacts/mallorca-ecommerce/src/lib/admin-xlsx.ts` — OOXML single-sheet (ZIP STORE write; inflate read).
- Import/export/plantilla restaurados; CSV permanece; sin SheetJS/ExcelJS.

### Postgres
- `011_cart_access_token.sql` test automatizado + rollback documentado.
- `docs/security/sql/provision_roles.sql`, `grant_app_least_privilege.sql`, `verify_app_role.sql`.
- `run-privilege-verify.mjs` PASS/FAIL en disposable.

### CSP
- `scripts/serve-prod.mjs` + `smoke:headers`; Replit sigue `serve=static` (documentar panel).

### Rate limit / authz
- Dual-instance integration; branch/cart/checkout coverage ampliada.

### Gate
- `pnpm security:release-gate` + `security-preflight` + `security-secret-scan`.
- `.github/workflows/security-ci.yml` invoca el mismo gate + gitleaks.

## Migraciones

| Archivo | Notas |
|---------|-------|
| `011_cart_access_token.sql` | Automatizado en disposable; staging/prod = Ops |
| `docs/security/sql/011_rollback_cart_access_token.sql` | `DROP COLUMN IF EXISTS access_token` |
