# Arquitectura actual y portabilidad

Revisado el 1 de diciembre de 2026. El inventario se basa en los manifiestos y el código presente en el repositorio; no se accedió a valores de secretos ni a datos de producción.

## Mapa

```text
Navegador
  ├── tienda React + Vite (archivos estáticos; build en dist/public)
  └── /api/* ──> API Express 5 / Node.js 24
                    ├── PostgreSQL + Drizzle
                    ├── Clerk para sesiones y roles
                    ├── App Storage/GCS para imágenes y documentos
                    ├── PayPal y Mercado Pago para checkout/webhooks
                    └── SMTP o Resend para correo
                         └── trabajador de recibos dentro del proceso API
```

En Replit, el artifact web responde en `/` y el API en `/api`. La API publica eventos de catálogo mediante SSE en `/api/catalog/events`; la tienda usa ese canal para sincronizar el catálogo. El API también procesa trabajos de correo cada dos minutos dentro de su proceso Node.

## Componentes y portabilidad

| Componente | Evidencia del código | Clasificación | Condición externa |
|---|---|---|---|
| Tienda | React, Vite y salida estática `artifacts/mallorca-ecommerce/dist/public` | Portable con configuración | Servir fallback SPA y conservar `/api` en el mismo origen o configurar CORS/API explícitamente. |
| API | Express 5, Node 24, `PORT`, `/api/healthz` | Portable con configuración | Necesita proceso Node persistente, URL pública, proxy inverso y variables privadas. |
| PostgreSQL | Drizzle y `DATABASE_URL` | Servicio externo compatible | Replit documenta conexión externa mediante la cadena de su herramienta de base de datos. La migración/cutover no se ha hecho; no compartir la base productiva entre Replit y otro host. |
| Autenticación | `@clerk/express`, `@clerk/react`; estado detectado: Clerk administrado por Replit | Bloqueante para salir de Replit | La documentación oficial indica que el tenant Clerk gestionado por Replit solo sirve a apps en Replit. Se necesita una instancia externa independiente y un plan aprobado para cuentas/sesiones. |
| Archivos | GCS mediante credenciales de sidecar `127.0.0.1:1106`; `PUBLIC_OBJECT_SEARCH_PATHS` y `PRIVATE_OBJECT_DIR` | Dependiente de Replit | App Storage no admite acceso externo directo; las imágenes y archivos requieren un destino nuevo y una transferencia controlada. |
| Pagos | PayPal Orders API, Mercado Pago Checkout Pro y webhooks | Integración externa portable | Requiere trasladar credenciales al gestor de secretos externo, revisar `PAYMENT_SECRETS_KEY`, registrar webhooks para el dominio y validar primero en sandbox. |
| Correo | Nodemailer/SMTP o Resend; trabajos persistidos en PostgreSQL | Portable con adaptación | El worker actual es un temporizador en el proceso API. En hosting bajo demanda puede pausarse; VPS permite mantenerlo junto al API mientras se opera una sola instancia. |
| Tiempo real | SSE, heartbeat cada 15 s, reconexión del cliente | Requiere proxy compatible | Desactivar buffering y confirmar timeouts. Hostinger Web Apps limita cada request a 120 s; un VPS ofrece control del proxy. |
| Ejecución | PNPM workspace, lockfile v9, Node 24 | Portable en Linux | `pnpm` está fijado; pruebas de integración requieren una base separada y con datos iniciales. |

## Dependencias específicas de Replit

- `.replit`, manifiestos `.replit-artifact` y plugins Vite de desarrollo se conservan para mantener el preview.
- El plugin de overlay y los plugins de cartografía/banner solo se cargan en desarrollo; el build externo no necesita esos plugins.
- El SDK de conectores del root no se usa en código del producto y se retiró de dependencias.
- App Storage usa el sidecar de Replit; no basta con copiar `DEFAULT_OBJECT_STORAGE_BUCKET_ID`.
- El tenant Clerk está administrado por Replit; copiar sus nombres de variables no lo vuelve utilizable desde Hostinger.
- `scripts/post-merge.sh` ejecuta el `push` de Drizzle después de merges en Replit. No es un paso de despliegue externo y no debe apuntarse a producción.

## Fuentes oficiales consultadas

- Replit Clerk Auth: https://docs.replit.com/features/auth-and-identity/clerk-auth
- Replit App Storage: https://docs.replit.com/features/data-and-storage/object-storage
- Conexión PostgreSQL de Replit: https://docs.replit.com/features/data-and-storage/connection-details
