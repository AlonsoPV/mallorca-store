# Variables de entorno

Los nombres de abajo se dedujeron del código y de las plantillas actuales; no se leyeron ni se documentaron valores reales. Usa el gestor de secretos del entorno externo para valores privados. `.env.example` contiene únicamente datos ficticios y vacíos.

## Backend

| Variable | Uso | Sensibilidad | Cuándo |
|---|---|---|---|
| `DATABASE_URL` | Conexión PostgreSQL usada por Drizzle y `pg` | Secreto | Obligatoria para iniciar el API. |
| `PORT` | Puerto HTTP del proceso API | Configuración | Obligatoria para iniciar el API; Compose la fija internamente. |
| `NODE_ENV` | Activa comportamiento de producción/desarrollo | Configuración | `production` fuera de desarrollo. |
| `CLERK_SECRET_KEY` | Validación y administración de sesiones | Secreto | Necesaria para autenticación externa; requiere una instancia Clerk independiente. |
| `CLERK_PUBLISHABLE_KEY` | Configuración de Clerk usada por el middleware del API | Pública/configuración | Debe corresponder a la misma instancia externa que la clave del servidor. |
| `PUBLIC_APP_URL` | URL canónica para recibos y recuperación de contraseña | Pública/configuración | HTTPS real en staging y producción. |
| `STOREFRONT_PUBLIC_URL`, `APP_BASE_URL` | Origen adicional de CORS y callbacks de pago | Pública/configuración | Alinear con el dominio que sirve la tienda. |
| `CORS_ORIGINS` | Lista separada por comas de orígenes autorizados | Pública/configuración | Opcional; limitar a los orígenes reales. |
| `PAYMENT_SECRETS_KEY` | Clave AES-256-GCM para credenciales de pago/correo guardadas en PostgreSQL | Secreto crítico | Requerida cuando se guardan esos secretos cifrados. Mantener exactamente la misma para leer datos existentes; si no, volver a configurar y cifrar credenciales con aprobación. |
| `PAYMENT_ENVIRONMENT`, `PAYPAL_ENVIRONMENT` | Selección del entorno del gateway; `PAYMENT_ENVIRONMENT` tiene precedencia | Configuración | Mantener `sandbox` hasta validar el paso a live. |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID` | PayPal Orders API y verificación del webhook | Secreto (excepto el ID público de cliente) | Opcionales hasta activar el proveedor. |
| `MERCADOPAGO_PUBLIC_KEY`, `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET` | Checkout y validación de Mercado Pago | Secreto (la clave pública es publicable) | Opcionales hasta activar el proveedor. |
| `RESEND_API_KEY` | Transporte de correo Resend | Secreto | Alternativa a SMTP. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | Conexión SMTP | Configuración | Opcionales si se usa Resend o buzones guardados en la app. |
| `SMTP_ECOMM_USER`, `SMTP_ECOMM_PASS`, `SMTP_PEDIDOS_USER`, `SMTP_PEDIDOS_PASS`, `SMTP_SUCURSAL_USER`, `SMTP_SUCURSAL_PASS` | Buzones SMTP por audiencia | Usuario/contraseña privados | Usar solo los buzones necesarios; nunca guardar contraseñas aquí en Git. |
| `ORDER_EMAIL_FROM_SYSTEM`, `ORDER_EMAIL_FROM`, `ORDER_EMAIL_FROM_BRANCH`, `ORDER_EMAIL_REPLY_TO` | Identidad visible de los correos | Pública/configuración | Direcciones aprobadas para el dominio de correo elegido. |
| `INITIAL_ADMIN_EMAIL` | Identidad configurada para el primer administrador | Dato de configuración | Definir por entorno; no usar un correo personal dentro de archivos rastreados. |

## Almacenamiento actual de Replit

`DEFAULT_OBJECT_STORAGE_BUCKET_ID`, `PUBLIC_OBJECT_SEARCH_PATHS` y `PRIVATE_OBJECT_DIR` están vinculadas a App Storage. El backend además obtiene credenciales desde el sidecar de Replit. No intentes rellenar estas variables con una cuenta de almacenamiento externa: la adaptación/migración de objetos no está implementada.

## Frontend

| Variable | Uso | Sensibilidad |
|---|---|---|
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk en navegador | Pública; debe coincidir con el backend. |
| `VITE_PUBLIC_SITE_URL` | Canonical/SEO de la tienda | Pública. |
| `VITE_CLERK_PROXY_URL` | Ruta de proxy Clerk si se necesita | Pública/configuración. |
| `BASE_PATH` | Prefijo de publicación Vite; por defecto `/` | Configuración. |
| `PORT` | Puerto local de Vite; por defecto `19488` | Configuración. |
| `VITE_LOCAL_DEV_AUTH`, `VITE_LOCAL_DEV_USERNAME`, `VITE_LOCAL_DEV_PASSWORD`, `LOCAL_DEV_AUTH` | Acceso local de desarrollo | Solo desarrollo; dejar deshabilitado en producción. |

**No pongas secretos en variables `VITE_*`**: Vite las incorpora al bundle del navegador.

## Variables de GitHub Actions

El workflow de validación no requiere credenciales de producción, PayPal, Clerk, SMTP ni PostgreSQL. La prueba de integración de promociones escribe datos y queda fuera del workflow hasta que exista un fixture y una base efímera aislada.
