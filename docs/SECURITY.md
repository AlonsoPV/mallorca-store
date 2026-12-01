# Seguridad y findings actuales

Revisado el 1 de diciembre de 2026. Los resultados corresponden al código y lockfile actuales; un resultado de auditoría indica una dependencia afectada, no evidencia de explotación.

## Resultados

| Revisión | Resultado | Consecuencia |
|---|---|---|
| Auditoría de dependencias de producción (`pnpm audit --prod`) | 0 críticas, 7 altas, 16 moderadas, 1 baja | El job `dependency-audit` falla deliberadamente con hallazgos altos. No publicar desde CI hasta revisar/remediar. |
| Escáner de dependencias del workspace | 0 críticas, 7 altas, 21 moderadas, 3 bajas | Incluye dependencias de desarrollo además de producción. |
| SAST | 0 findings | No se detectaron findings en esta ejecución; no equivale a una garantía de ausencia de vulnerabilidades. |
| Privacidad / flujo de datos | 1 medio | El formulario de checkout conserva nombre, correo, teléfono y dirección en `sessionStorage` para recuperación del borrador. |
| Escaneo de secretos en todo el historial Git | No ejecutado con un escáner dedicado | Se revisó la lista de archivos `.env` versionados, pero eso no reemplaza un escaneo de historial. |

## Hallazgos altos de producción

- **`xlsx@0.18.5` — 2 advisories altos:** contaminación de prototipos y ReDoS. La fuente de advisories no publica una versión corregida. Mallorca importa hojas de cálculo, por lo que sustituir la librería o añadir una fuente mantenida requiere pruebas específicas de importación. No se forzó una sustitución.
- **`nodemailer@7.0.13` — 4 advisories altos:** las versiones corregidas indicadas por la auditoría comienzan en versiones 8, 9 y 10 según el advisory. Se necesita probar la configuración SMTP, recibos y reintentos antes de un salto mayor.
- **`zod@3.25.76` — 1 advisory alto:** la corrección publicada requiere `zod >=4.6.6`. El proyecto usa subpaths de Zod v4 desde su instalación actual, pero pasar a paquete principal Zod 4 puede cambiar compatibilidad; requiere regenerar esquemas/tipos y pruebas.

Las actualizaciones seguras de dependencias transitivas del mismo major y el parche de Vite redujeron el riesgo crítico detectado inicialmente; el audit de producción aún termina con código distinto de cero debido a los findings altos anteriores. El CI no los oculta ni los convierte en éxito.

## Riesgos de datos

- El token de acceso al recibo invitado se guarda en `sessionStorage`, no en almacenamiento persistente; Checkout elimina la copia antigua de `localStorage`.
- El borrador aún contiene PII de entrega y compra en `sessionStorage`. La sesión del navegador limita su persistencia al tab, pero no protege frente a XSS en el mismo origen. Revisar retención/cifrado antes de ampliar el uso de borradores.
- Los correos y credenciales de proveedores guardados en PostgreSQL usan AES-256-GCM y dependen de `PAYMENT_SECRETS_KEY`. Conservar esa clave para descifrar filas existentes; rotarla requiere un procedimiento de re-cifrado.
- El checkout llama al gateway dentro del lock de la orden para mantener el comportamiento de idempotencia existente. No mover llamadas fuera de ese lock sin coordinación durable de retries e idempotencia del proveedor.
- No se realizó acceso a base productiva, cambios de pagos live, cambios de DNS ni publicación.

## Siguiente remediación

1. Decidir sustitución/aislamiento de `xlsx`; validar límites de tamaño y procesamiento de archivos en staging.
2. Probar Nodemailer actualizado en una rama separada con pruebas de correo y TLS.
3. Planificar la migración compatible a Zod 4 y regenerar artefactos API antes de cambiar producción.
4. Ejecutar un escaneo de secretos dedicado sobre el historial Git antes de publicar la rama en un repositorio externo.
