# Compatibilidad con Hostinger

## Dictamen

**Recomendación técnica provisional: Hostinger VPS con Coolify**, no hosting web compartido/administrado para el despliegue actual. El plan contratado no fue proporcionado, así que elegibilidad comercial, costo y recursos facturados quedan pendientes de confirmación.

## Evidencia oficial

Consultada el 1 de diciembre de 2026:

- Hostinger Web Apps admite Node 18, 20, 22 y 24; importa repositorios GitHub/GitLab y compila según root, build command, output y entry file: https://docs.hostinger.com/node.js/overview
- Planes con Web Apps en hPanel incluyen Business Web Hosting y planes Cloud indicados por Hostinger: https://docs.hostinger.com/node.js/creating-an-app
- La aplicación administrada puede detenerse tras inactividad; las solicitudes tienen límite de 120 s; no hay workers siempre activos, WebSockets entrantes, puertos personalizados ni servicios adicionales como Redis/Docker: https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans
- Coolify autohospedado requiere como mínimo 2 CPU, 2 GB RAM y 10 GB de disco, además de Linux y acceso SSH: https://coolify.io/docs/start-with-self-hosted
- La provisión de un VPS desde Coolify crea un cargo de Hostinger; no se creó ni se contrató nada: https://coolify.io/docs/core/infrastructure/servers/provision-cloud-server

## Por qué no hosting administrado

La app ejecuta el worker de correos como temporizador dentro del proceso API y mantiene conexiones SSE de catálogo. Los límites publicados de Hostinger Web Apps no garantizan ejecución del worker mientras no hay tráfico, y una request se corta tras 120 segundos. Aunque la tienda estática y Express individualmente usan tecnologías soportadas, el proyecto necesita resolver dos salidas (`/` y `/api`), persistencia y conexiones SSE. No es correcto declarar el despliegue completo compatible sin probar la arquitectura exacta.

## Configuración recomendada para VPS + Coolify

- **Repositorio:** GitHub privado; conectar con permisos de solo lectura/deploy y elegir una rama protegida.
- **Root directory:** raíz del monorepo, donde están `pnpm-workspace.yaml` y `pnpm-lock.yaml`.
- **Runtime/build:** imagen Docker multi-etapa Node.js 24; Nginx sirve el bundle estático y enruta `/api` al servicio API.
- **Servicio visible:** `web`, puerto interno `8080`; el contenedor API permanece solo en la red de Compose.
- **Variables:** configurarlas en Coolify, separando staging/producción. Revisa `docs/ENVIRONMENT_VARIABLES.md`.
- **Health check:** `/api/healthz` solo verifica que Express responde; no afirma que PostgreSQL, Clerk, pagos o almacenamiento estén listos.
- **Dominio/SSL:** configurar el dominio y certificado en Coolify después de resolver dominio canónico, Clerk, pagos, correo y almacenamiento. No cambiar DNS ahora.
- **Persistencia:** PostgreSQL y almacenamiento de objetos siguen siendo servicios administrados aparte; Compose no crea bases ni copia objetos.
- **Workers/SSE:** mantener un solo worker activo durante el corte; confirmar proxy sin buffering, timeout largo y reconexión SSE.

El mínimo de Coolify es únicamente el mínimo del panel. **No es una estimación validada de los recursos de Mallorca**; no se midió CPU, RAM, concurrencia ni tamaño de datos de producción. Debe medirse con staging antes de escoger el tamaño de VPS.
