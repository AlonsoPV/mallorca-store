# Branch isolation integration (P0)

## Status: BLOCKED (2026-12-03)

Cannot run against real Postgres from this workstation (`DATABASE_URL` unset).  
Runner: `pnpm --filter @workspace/api-server run test:integration` (Windows-safe `os.tmpdir()` via `scripts/run-integration.mjs`).

## Required fixture

1. Two active branches A/B.
2. Staff user assigned only to A.
3. Global admin/operations user.
4. Seed: order, customer, product config, category-responsible, promotion, report data on both branches.

## Negative cases (IDOR)

Scoped staff must receive 403/404 empty when targeting branch B for:

- Admin orders list/detail
- Customers search
- Products / promotions visibility
- Reports
- Category-responsibles list
- Inventory alerts

Global actor may access both.

Existing seed coverage starts in `admin-promotions.test.ts`; extend that file or add sibling once DB is available.
