# Rollback de una futura migración

## Antes del corte

- Mantener Replit y sus servicios sin cambios mientras Hostinger esté en staging.
- Revertir el despliegue de staging al último build aprobado desde Coolify; no restaurar ni borrar datos productivos desde la aplicación.
- Un fallo de staging no requiere cambiar DNS ni tocar producción.

## Durante el corte

1. Pausar compras o escrituras según el plan acordado.
2. Mantener activa una sola autoridad de datos y un solo worker de correo.
3. Si el dominio ya cambió pero todavía no hay escrituras externas aceptadas, volver el DNS al destino anterior y validar SSL/rutas.
4. Confirmar callbacks de pago y webhooks al destino activo; no reenviar eventos a ambos entornos.

## Después de aceptar escrituras externas

Volver DNS por sí solo no recupera pedidos, inventario, pagos ni archivos creados en el nuevo entorno. Antes de volver, reconciliar las escrituras posteriores al corte o restaurar desde el respaldo aprobado. Comparar pedidos, pagos y eventos antes de permitir nuevas compras. Si esa reconciliación no es posible, mantener el destino actual y detener nuevas transacciones mientras se resuelve.

## Protecciones permanentes

- No usar `git push --force`.
- No ejecutar scripts de schema sobre producción como mecanismo de rollback.
- No restaurar un backup sobre producción sin aprobación explícita y un respaldo previo.
- Preservar MX, SPF, DKIM y DMARC durante cambios de DNS.
- Mantener la versión Replit disponible hasta cerrar la estabilización.
