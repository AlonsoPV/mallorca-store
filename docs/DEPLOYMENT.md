# Build y despliegue

## Desarrollo y builds

Instala con el gestor y lockfile fijados:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run build
```

El API se compila a `artifacts/api-server/dist/index.mjs`. La tienda se compila a `artifacts/mallorca-ecommerce/dist/public`. El build Vite usa `/` y el puerto local `19488` por defecto; el preview de Replit conserva los valores de su artifact.

Para desarrollo local, inicia el API con `PORT=8080` y Vite hace proxy de `/api` al API. No habilites `LOCAL_DEV_AUTH` ni los usuarios locales fuera de desarrollo.

## Docker Compose preparado

La imagen compila desde el root del monorepo, instala dependencias con el lockfile congelado, sirve los archivos Vite mediante Nginx y envía `/api/*` a Express. El proceso API no publica su puerto al exterior. El proxy desactiva buffering para que SSE funcione.

```sh
docker compose build
docker compose config
```

Para iniciar contenedores se requieren secretos externos y una base de staging; no uses la base productiva mientras Replit siga operando. El compose no crea ni migra PostgreSQL y no proporciona Clerk ni almacenamiento externo.

En Coolify, conecta el repositorio privado de GitHub y selecciona el compose raíz. Expón únicamente el servicio `web` en el puerto interno `8080`; configura variables en Coolify, no en el repositorio. Conserva el branch de producción protegido y no conectes despliegue automático hasta que el CI esté verde y los bloqueos de `docs/PRODUCTION_READINESS.md` estén resueltos.

## Health check y proxy

- API liveness: `GET /api/healthz` responde estado de proceso, no valida base de datos.
- Tienda: `/` sirve `index.html` y conserva rutas SPA.
- Proxy: debe transmitir `/api` sin eliminar el prefijo, `Host`, `X-Forwarded-Proto` y `X-Forwarded-For`.
- SSE: desactiva buffering y configura un timeout mayor que el intervalo de heartbeat. El cliente reintenta conexión, pero esto no sustituye una prueba en el proxy real.

## No ejecutar en producción

- No ejecutes `pnpm --filter @workspace/db run push` contra la base productiva desde una clonación externa.
- No configures `DATABASE_URL` de producción en CI ni en una laptop.
- No inicies el worker externo a la vez que el worker de Replit.
- No hagas cambios de DNS, webhooks ni credenciales live como parte de un build.
