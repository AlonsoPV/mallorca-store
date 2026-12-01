# Plan de migración fuera de Replit

Este documento prepara el procedimiento; no migra datos, usuarios, DNS ni servicios.

## Fase 1: preparación

1. Mantener Replit como autoridad de producción y conservar la rama actual sin force-push.
2. Elegir el plan Hostinger exacto y confirmar acceso SSH/VPS si se aprueba Coolify.
3. Crear GitHub Actions y proteger la rama de producción. No activar auto-deploy hasta que validaciones, secretos y staging estén listos.
4. Crear entornos separados de staging para PostgreSQL, Clerk, almacenamiento, correo y pagos.
5. Inventariar los nombres de variables en `docs/ENVIRONMENT_VARIABLES.md`; transferir secretos manualmente al gestor externo, nunca desde logs ni archivos `.env`.

## Fase 2: resolver los bloqueos

- **Clerk:** el tenant actual es administrado por Replit y no se puede usar en hosting externo. Crear una instancia independiente y decidir con el propietario cómo recrear/migrar cuentas, sesiones y callbacks. No asumir que contraseñas o usuarios se transfieren directamente.
- **App Storage:** el acceso depende del sidecar Replit. Elegir un almacenamiento externo compatible, definir cómo se copiarán objetos públicos y privados desde un entorno autorizado y probar permisos de lectura/subida antes de mover tráfico.
- **PostgreSQL:** Replit documenta acceso externo a su DB por connection string, pero no se ha validado conectividad desde Hostinger ni debe compartirse productivo durante una operación dual. Preferir un PostgreSQL de staging para probar el API; para producción, acordar una ventana de corte, respaldo del proveedor y verificación de integridad.
- **Secretos cifrados:** conservar `PAYMENT_SECRETS_KEY` idéntica si se llevan filas cifradas; si cambia, configurar de nuevo las credenciales en un procedimiento controlado. No incluirla en una imagen ni en el repositorio.
- **Pagos/correo:** mantener pagos en sandbox, validar callbacks y webhooks en staging, probar el correo a buzones de prueba y confirmar que solo un worker procesa la cola.

## Fase 3: staging

1. Desplegar la rama protegida con compose en Hostinger VPS/Coolify, usando PostgreSQL y servicios externos de prueba.
2. Confirmar `/`, `/api/healthz`, navegación SPA, CORS, cookies, SSE, Clerk, imágenes, upload autenticado, recibos y pagos sandbox.
3. Reiniciar contenedores y servidor; verificar que no se pierdan archivos ni trabajos.
4. Ejecutar pruebas funcionales y de seguridad; registrar evidencia y resolver hallazgos P0/P1.
5. Medir CPU, memoria, builds, conexiones y recuperación antes de elegir el tamaño final del servidor.

## Fase 4: corte productivo, solo con autorización

1. Preparar respaldo restaurable y checklist de DNS, SSL, MX, SPF, DKIM, DMARC, webhooks y callbacks.
2. Definir cuándo dejar de aceptar escrituras en Replit, sincronizar datos y transferir el procesamiento del worker.
3. Detener o desactivar el worker anterior antes de habilitar el nuevo.
4. Cambiar el dominio solo después de validar DNS propuesto sin alterar registros de correo.
5. Verificar compras, inventario, cobros, notificaciones y correos; monitorear errores y tiempos.

## Fase 5: estabilización

Conservar Replit disponible hasta que la nueva autoridad de datos, pagos, correo y archivos sea estable. Retirarlo únicamente después de reconciliar registros y tener rollback aprobado.

## Bloqueos externos que requieren al propietario

- Plan de Hostinger contratado y VPS objetivo.
- Nueva cuenta/tenant Clerk y política de usuarios.
- Servicio externo de objetos y método aprobado para migrar imágenes/documentos.
- Destino final de PostgreSQL y ventana de corte.
- Dominio canónico y validación de DNS/correo.
- Aprobación de credenciales live y webhooks de pagos.
