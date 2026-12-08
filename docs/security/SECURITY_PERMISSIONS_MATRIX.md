# SECURITY_PERMISSIONS_MATRIX.md

Fuente: `lib/access-policy.mjs`, `middlewares/auth.ts`, handlers admin/storefront.

## Roles

| Rol | Alcance de sucursal | Notas |
|-----|---------------------|-------|
| `staff` | Asignaciones activas | Scoped |
| `branch_manager` | Asignaciones activas | Scoped |
| `operations` | Global | Todas las sucursales |
| `operations_manager` | Global | Todas las sucursales |
| `manager` | Global (legacy) | Revisar asignación |
| `admin` | Global + módulo `roles` | Incluye correos/mailboxes |
| `customer` | N/A | Solo storefront/auth propia |

## Módulos admin

| Módulo | Recursos típicos |
|--------|------------------|
| `dashboard` | `/admin/summary` |
| `orders` | pedidos, clientes, cupones |
| `products` | productos, inventario, import, promociones |
| `branches` | sucursales, menús, carrusel |
| `alerts` | alertas inventario |
| `users` | usuarios, assignments, category-responsibles |
| `payments` | métodos/proveedores |
| `reports` | reportes |
| `roles` | access policy + mailboxes (admin) |

## Controles de scope (Phase 2 review)

| Área | Control |
|------|---------|
| Orders / customers / inventory / alerts | `canAccessBranch` |
| Assignments / category-responsibles mutate | `assignmentActor` → `hasGlobalBranchAccess` |
| List category-responsibles | `getAccessibleBranchIds` |
| Product promotions GET | `productVisibleInScope` |
| Coupons / payment providers | `hasGlobalBranchAccess` |
| Reports | query + branch access |
| Storefront cart/checkout | `requireCartAccess` (`access_token`) |
| Guest order | `secretsMatch(guestAccessToken)` |
| Careers / orders create | `rateLimit` DB-backed fail-closed |
| Upload URL | staff + MIME + 8MB |

## RLS — Alternativa A

No hay políticas Postgres. Aislamiento **solo API**. Compromiso de `DATABASE_URL` bypasea RBAC.  
Auditoría de privilegios: `docs/security/sql/audit_db_privileges.sql` (Ops).

## Excepciones de diseño

- Catálogo/menús públicos: anónimo.
- Carrito: capability UUID + secret en storage (no login); UUID solo insuficiente (integration PASS).
- Rate limit: DB compartido; fail-closed si DB cae en paths sensibles.
- Import/export productos: **CSV + OOXML `.xlsx`** (cliente; sin SheetJS/ExcelJS).

## Phase 3 isolation evidence

Ver matriz en `SECURITY_TEST_REPORT.md` (staff A/B, admin, anónimo, guest cart).
