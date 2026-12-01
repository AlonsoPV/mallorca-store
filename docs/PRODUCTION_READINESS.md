# Dictamen de preparación para producción

Revisado el 1 de diciembre de 2026.

**Estado: NO-GO para mover tráfico a Hostinger.** La rama incluye documentación, CI y una imagen Docker que compila; todavía hay dependencias obligatorias ligadas a Replit, hallazgos altos de producción y decisiones de migración pendientes.

| Área | Estado | Evidencia / requisito pendiente |
|---|---|---|
| Tipo, pruebas y build | Validado en el workspace | `pnpm run typecheck`, `pnpm test` y `pnpm run build` pasan localmente. |
| Imágenes Docker | Build validado | `docker compose build` genera `api` y `web`; no se inició un deployment ni se conectaron servicios externos. |
| CI | Preparado, no ejecutado en GitHub | Workflow corre tipos, pruebas, build e imágenes. No se ha publicado esta rama; el job de auditoría falla por 7 hallazgos altos de producción. |
| Rama/repositorio | Local solamente | Los cambios de esta entrega no están committeados ni pusheados; la rama local `chore/production-portability` conserva un commit previo por delante de `origin/main`. GitHub no recibió estos cambios. |
| Hostinger | Plan no confirmado | Hosting administrado no cumple el requisito de proceso persistente/SSE según los límites publicados; VPS + Coolify queda como recomendación provisional. |
| Autenticación | Bloqueante | El tenant actual es Clerk administrado por Replit y no autentica un app externo. Falta instancia/tenant externo y plan de cuentas. |
| Imágenes y documentos | Bloqueante | App Storage depende de un sidecar de Replit. Falta destino externo, adaptador y transferencia aprobada de archivos. |
| PostgreSQL | No migrado | No se conectó Hostinger ni se movieron datos. La conexión externa documentada por Replit no significa que el corte sea seguro. Falta staging y plan de escrituras/worker. |
| Pagos | Sandbox/no aprobados para live | Faltan validación de comercio, claves y webhooks externos, y revisión de `PAYMENT_SECRETS_KEY`. |
| Correo/worker | No probado fuera de Replit | El worker de recibos corre cada dos minutos dentro del API. Necesita ejecución persistente y una sola instancia activa durante el corte. |
| Dominio/DNS | Sin cambios | Falta dominio canónico, SSL y plan que preserve MX, SPF, DKIM y DMARC. |
| Seguridad | Bloqueante para publicación | 7 vulnerabilidades altas en dependencias de producción; ver [`SECURITY.md`](SECURITY.md). |

## Criterio para cambiar a GO

No publicar ni apuntar DNS hasta completar una prueba de staging con una instancia Clerk externa, almacenamiento migrado, PostgreSQL aislado, correo funcional, pagos sandbox, SSE a través del proxy, builds CI verdes y revisión de todos los hallazgos altos. Después, acordar ventana de corte, backup restaurable, transferencia del worker y rollback con el propietario.

**No se ejecutó ninguna migración, publicación, compra de VPS, cambio de DNS ni actualización de credenciales live.**
