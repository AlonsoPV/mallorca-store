# Audit exceptions (pnpm audit --prod)

Allowlist for CI when a critical/high finding cannot be bumped safely.
**Goal: empty active allowlist.** Unsigned / overdue exceptions block production GO.

## Active exceptions

_None._ `pnpm audit --prod` must report **0** critical/high.

## Closed

| Package | Advisory | Resolution | Evidence |
|---------|----------|------------|----------|
| `xlsx` | GHSA-4r6h-8v6p-xvw6 / GHSA-5pgg-2g8v-p4x9 | **Removed** then restored UX via dep-free OOXML (`admin-xlsx.ts`) | Prod audit clean; no SheetJS/ExcelJS |
| `zod` | GHSA-mrhx-c7xc-m3w5 | **Migrated** catalog to `^4.6.7` + Orval `version: 4` regen | `pnpm audit --prod` = 0 high; unit `.max()` regression |

## Process

1. Prefer bump / parent bump / override / remove before listing here.
2. CI / `pnpm security:release-gate` fails on any unlisted critical/high (`pnpm audit --prod`).
3. Do not re-add packages without owner signature + review date.
