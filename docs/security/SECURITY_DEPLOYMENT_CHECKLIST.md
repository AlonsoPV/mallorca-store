# SECURITY_DEPLOYMENT_CHECKLIST.md

Ver `SECURITY_OWNER_ACTIONS.md` y `SECURITY_RELEASE_GATE.md`.

## Orden staging → prod (sin secretos embebidos)

1. Backup DB.
2. `pnpm security:preflight` en el entorno de deploy (imprime CONFIGURED/MISSING/SAFE/UNSAFE, sin valores).
3. Confirmar Secrets: `DATABASE_URL`, Clerk, `PAYMENT_SECRETS_KEY`, SMTP, pagos, GCS, `INITIAL_ADMIN_EMAIL`, CORS/URLs.
4. `LOCAL_DEV_AUTH` off en production.
5. Aplicar `lib/db/migrations/011_cart_access_token.sql`.
6. (Opcional Ops) `provision_roles.sql` + `grant_app_least_privilege.sql` + `verify_app_role.sql`.
7. Deploy API **antes o junto** con SPA que envía `x-cart-token`.
8. Deploy SPA (Excel OOXML + CSV, meta CSP). Preferir `serve-prod.mjs` si el host permite Node; si Replit static, configurar los mismos headers en panel/CDN.
9. Verificar headers documento (`Content-Security-Policy` con `frame-ancestors 'none'`, nosniff, Referrer-Policy, Permissions-Policy).
10. Smoke: healthz, guest cart token, admin staff scoped, careers/orders 429, webhook sandbox.

## Rollback

1. Redeploy API/SPA previos.
2. `docs/security/sql/011_rollback_cart_access_token.sql` tras backup.
3. Rate limit: revert a in-memory solo si es necesario (pierde distribución).

## Secretos — clasificación (sin valores)

| Variable | Clasificación |
|----------|---------------|
| `DATABASE_URL` / Clerk / SMTP / GCS / pagos | Ops — preflight MISSING/CONFIGURED |
| `INITIAL_ADMIN_EMAIL` | SAFE si ausente (fail-safe) |
| `LOCAL_DEV_AUTH` | SAFE si false/ausente; UNSAFE si true en production |
