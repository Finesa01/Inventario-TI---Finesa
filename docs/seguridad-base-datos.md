# Autorización y trazabilidad en PostgreSQL

La migración `20261214210000_seguridad_permisos_sesiones.sql` corrige los controles de datos identificados el 14 de diciembre de 2026. Se ejecuta mediante el servicio habitual de migraciones; no modifica las migraciones aplicadas ni reescribe actas, movimientos o eventos históricos.

## Documentos y permisos

| Acceso                  | Regla en PostgreSQL                                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repositorio e ítems     | `repositorio_ver` o `firmas_capturar`, dentro del ecosistema propio.                                                                                                                                  |
| Acta del técnico        | Su autor conserva acceso si mantiene el permiso de entrega/devolución correspondiente; un cambio requiere ambos.                                                                                      |
| Agregar ítems           | Autor del acta pendiente y permisos vigentes del tipo. La revocación se aplica en la siguiente operación.                                                                                             |
| Reportes                | `reportes_exportar` permite consultar los datos de actas firmadas para generar los reportes existentes. No concede acceso a sus archivos de Storage.                                                  |
| PDF original en Storage | Repositorio, captura, autor autorizado o el propio empleado del acta. Se verifica el documento referenciado y su ecosistema. La función de descarga usa el cliente del usuario para aplicar esta RLS. |
| Estadísticas            | Las dos RPC agregadas exigen `estadisticas_ver`. Todas sus fuentes se filtran por el ecosistema del solicitante; este permiso no permite leer actas ni descargar PDF.                                 |

Las estadísticas usan `SECURITY DEFINER` con `search_path` fijo y comprobación de permiso antes de consultar. Así pueden contar documentos sin conceder al usuario acceso a las filas del repositorio. Las funciones no reciben un propietario arbitrario: lo resuelven desde la sesión validada.

## Operaciones reservadas

La edición general de equipos no puede cambiar su identificador, autor, fecha de creación, origen del código interno, fecha del préstamo ni metadatos de reparación o baja. Las RPC de negocio mantienen esas operaciones y su auditoría. Al crear un equipo desde la API, el servidor fija el autor y las marcas de tiempo.

Las recepciones parciales o completas se registran con `recibir_pedido_linea`. Una actualización directa no puede marcarlas. La validación comprueba además que las cantidades realmente recibidas correspondan al estado. La creación, envío, cancelación y eliminación de borradores conservan su flujo; solo se elimina un borrador. La fecha de cierre se fija en el servidor y la trazabilidad no se puede editar.

Las guardas de edición directa se ejecutan como `SECURITY INVOKER` y distinguen el rol `authenticated` de la RPC autorizada. No dependen de una bandera de sesión controlable por el solicitante.

## Auditoría

Cada evento nuevo recibe un `owner_id` calculado desde el documento, el snapshot o el actor. El administrador puede ver los eventos de aceptación y correo de su ecosistema aunque `user_id` sea nulo. Un auxiliar no recibe acceso a auditoría.

Los eventos antiguos permanecen intactos. Para las filas sin `owner_id`, la lectura resuelve el contexto desde el snapshot o documento existente; si no puede determinarse un propietario, falla cerrado. Los triggers que impiden actualizar o eliminar auditoría siguen activos.

## Vigencia AD

La autorización vence **ocho horas después de `ad_sesiones.created_at`**, que representa la comprobación corporativa original. Renovar el JWT de Supabase no renueva este plazo. Una nueva autorización requiere un nuevo ingreso y una nueva sesión; registrar otra vez la misma sesión no modifica la fecha original.

El vencimiento se aplica a RLS, Storage y a las RPC que verifican roles o permisos, aunque un cliente mantenga un JWT técnicamente vigente. También se exige que la sesión Auth exista y que la vinculación AD siga activa. Al retirar el acceso de una persona, debe desactivarse su perfil o vinculación local para revocación inmediata; el plazo máximo no sustituye el procedimiento de baja.

## Verificación

`tests/rls/seguridad-regresiones.test.ts` ejecuta las migraciones reales en PostgreSQL efímero con identidades sintéticas. Comprueba denegación sin permisos, aislamiento entre ecosistemas, estadísticas sin acceso a documentos, revocación de creación, metadatos reservados, recepción transaccional, auditoría de aceptación y vencimiento AD. No se conecta al directorio ni modifica la instalación operativa.
