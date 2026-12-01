# Mallorca Ecommerce

Tienda online con catálogo y disponibilidad por sucursal, API administrativa y pagos en línea.

## Requisitos

- Node.js 24
- pnpm 10.26.1 (fijado en `package.json`)
- PostgreSQL para la API y las pruebas que usen base de datos

## Desarrollo local

```sh
pnpm install --frozen-lockfile
```

Configura las variables necesarias en un archivo local ignorado por Git. Para los nombres y el propósito de cada variable, consulta [`docs/ENVIRONMENT_VARIABLES.md`](docs/ENVIRONMENT_VARIABLES.md).

Ejecuta la API y la tienda en terminales separadas:

```sh
PORT=8080 pnpm --filter @workspace/api-server run dev
```

```sh
PORT=19488 BASE_PATH=/ API_PROXY_TARGET=http://127.0.0.1:8080 \
  pnpm --filter @workspace/mallorca-ecommerce run dev
```

La tienda utiliza `/api` para comunicarse con la API. El proxy de Vite solo se usa en desarrollo.

## Validaciones

```sh
pnpm run typecheck
pnpm test
pnpm run build
```

`pnpm test` ejecuta pruebas unitarias y de interfaz que no requieren una base de datos. La integración de promociones (`pnpm --filter @workspace/api-server run test:integration`) escribe datos de prueba y solo debe ejecutarse contra una base aislada, nunca contra producción ni contra una base compartida.

El build de la tienda genera archivos estáticos en `artifacts/mallorca-ecommerce/dist/public`. La API compilada queda en `artifacts/api-server/dist/index.mjs`.

## Arquitectura y despliegue

- [Mapa de arquitectura y dependencias](docs/ARCHITECTURE.md)
- [Reglas del proyecto para Cursor](.cursor/rules/mallorca-project.mdc)
- [Variables de entorno](docs/ENVIRONMENT_VARIABLES.md)
- [Despliegue local y con contenedores](docs/DEPLOYMENT.md)
- [Evaluación de Hostinger](docs/HOSTINGER.md)
- [Plan de migración](docs/MIGRATION.md)
- [Seguridad y preparación para producción](docs/SECURITY.md)
- [Rollback](docs/ROLLBACK.md)
- [Dictamen GO / NO-GO](docs/PRODUCTION_READINESS.md)

**La tienda todavía no está lista para migrarse a producción externa.** La autenticación Clerk administrada por Replit y App Storage tienen dependencias de Replit que requieren una transición propia. No conectes simultáneamente Replit y un host externo a la base de datos de producción.

## Compatibilidad actual

Replit conserva sus manifiestos y ejecución actuales. La imagen Docker solo prepara el proceso técnico de despliegue; no reemplaza la autenticación ni el almacenamiento actuales y no significa que ya exista una migración aprobada.
