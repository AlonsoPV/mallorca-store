# SECURITY_RESIDUAL_RISKS.md

Fecha: 2026-12-04 (Final Security Closure)

| ID | Sev | Riesgo | Estado | Bloquea prod GO |
|----|-----|--------|--------|-----------------|
| R2 | HIGH | SheetJS/ExcelJS advisories | **Cerrado** — OOXML interno sin esas deps | No |
| R3 | HIGH | `zod` GHSA-mrhx-c7xc-m3w5 | **Cerrado** — Zod ≥4.6.7 | No |
| R1 | CRITICAL ops | Secretos / rotación | Preflight+scan locales; rotación humana solo con evidencia | **Sí** hasta Ops |
| R4 | HIGH | Integración aislamiento | **PASS** (expandida) | No (código) |
| R5 | MED | Privilegios Neon | Scripts + verify PASS en disposable; **Neon NOT VERIFIED** | **Sí** hasta Ops |
| R6 | MED | Cart capability | PASS (legacy mint + preview) | No |
| R7 | MED | Rate limit distribuido | Dual-instance PASS | No |
| R8 | MED | CSP edge Replit static | `serve-prod` smoke PASS; live host **NOT VERIFIED** | Staging |
| R9 | INFO | MFA Clerk | Manual | Recomendado |
| R10 | MED | CI remoto | YAML alineado; run **NOT VERIFIED** | Merge condicional externo |

## Aceptación

Allowlist High activa: **vacía**. Ver `audit-exceptions.md`.
