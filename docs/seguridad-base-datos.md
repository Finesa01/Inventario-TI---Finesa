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

Cada evento nuevo recibe un `owner_id` calculado desde el documento, el snapshot o el actor. La jerarquía de `20261218131000_jerarquia_administracion.sql` reserva la consulta y exportación de auditoría al superadministrador de ese ecosistema, incluidos los eventos de aceptación y correo sin `user_id`. Administradores y auxiliares no reciben acceso a la bitácora; conservan los historiales operativos autorizados de equipos y actas. El superadministrador no recibe permisos operativos ni acceso a archivos de Storage del inventario.

Los eventos antiguos permanecen intactos. Para las filas sin `owner_id`, la lectura resuelve el contexto desde el snapshot o documento existente; si no puede determinarse un propietario, falla cerrado. Los triggers que impiden actualizar o eliminar auditoría siguen activos.

## Vigencia AD

La autorización vence **ocho horas después de `ad_sesiones.created_at`**, que representa la comprobación corporativa original. Renovar el JWT de Supabase no renueva este plazo. Una nueva autorización requiere un nuevo ingreso y una nueva sesión; registrar otra vez la misma sesión no modifica la fecha original.

El vencimiento se aplica a RLS, Storage y a las RPC que verifican roles o permisos, aunque un cliente mantenga un JWT técnicamente vigente. También se exige que la sesión Auth exista y que la vinculación AD siga activa. Al retirar el acceso de una persona, debe desactivarse su perfil o vinculación local para revocación inmediata; el plazo máximo no sustituye el procedimiento de baja.

## Verificación

`tests/rls/seguridad-regresiones.test.ts` ejecuta las migraciones reales en PostgreSQL efímero con identidades sintéticas. Comprueba denegación sin permisos, aislamiento entre ecosistemas, estadísticas sin acceso a documentos, revocación de creación, metadatos reservados, recepción transaccional, auditoría de aceptación y vencimiento AD. No se conecta al directorio ni modifica la instalación operativa.

## Salud PostgreSQL para SigNoz

La migración `20261215190000_telemetria_postgresql_agregada.sql` añade
`telemetry_database_snapshot()`, sin argumentos. Devuelve un objeto JSON plano
con `schema_version=1` y 33 claves fijas cuyos valores son números o `null`.
Consulta únicamente catálogos de la base conectada (`current_database()`), sin
leer filas del inventario ni `pg_stat_statements`. No devuelve SQL, usuarios,
direcciones IP, nombres de bases/tablas, documentos ni datos personales.

La ejecución está revocada para `PUBLIC`, `anon` y `authenticated`. El servidor
necesita `service_role` tanto en el contexto de autenticación como en el rol SQL
o la conexión original. La función es `SECURITY DEFINER` con
`search_path=pg_catalog,pg_temp`; no concede `pg_monitor` ni `pg_read_all_stats`
a la aplicación. Si el propietario de la función carece de visibilidad de todas
las sesiones, `activity_stats_available=0` y los estados de conexiones son
`null`; el total de conexiones sigue disponible.

Semántica de las métricas:

- Conexiones y bloqueos son instantáneos e incluyen la consulta de monitorización.
  `connections_waiting` cuenta sesiones activas esperando un evento; no incluye
  conexiones ociosas simplemente esperando otra petición. `connections_max`
  representa el límite compartido del clúster, no los cupos disponibles para la app.
- Los contadores de transacciones, bloques, deadlocks y tuplas provienen de las
  estadísticas acumuladas. Se reinician
  cuando PostgreSQL reinicia esas estadísticas; `stats_reset_unix_seconds`
  permite detectarlo. Con `track_counts=off`, esos contadores, la proporción de
  caché y las estimaciones de filas se devuelven como `null`.
- Los tiempos de I/O están en segundos y son `null` si `track_io_timing=off`.
  `cache_hit_ratio` mide aciertos en buffers de PostgreSQL y es `null` sin
  muestras; no representa la caché del sistema operativo.
- `tables_total` cuenta tablas no pertenecientes al sistema, en todos los
  esquemas de la base conectada. `tables_live_tuples_estimate` y
  `tables_dead_tuples_estimate` son estimaciones agregadas, no recuentos exactos.
- Los bloqueos se limitan a esta base o a sus sesiones. Se omiten objetos
  compartidos y bloqueos de transacciones preparadas que no puedan atribuirse
  a esta base. El tamaño se devuelve como `null` si la operación no está
  disponible o no tiene permiso.

La función configura límites de sentencia y espera de bloqueos. El muestreador
debe mantener además su propio plazo HTTP y no solapar solicitudes: la
configuración de una función no sustituye el límite del cliente.
`tests/rls/telemetria-postgresql.test.ts` verifica el contrato, permisos y
disponibilidad parcial con migraciones reales sobre PGlite aislado.

Referencias: [estadísticas de PostgreSQL](https://www.postgresql.org/docs/17/monitoring-stats.html)
y [alcance de pg_locks](https://www.postgresql.org/docs/17/view-pg-locks.html).

## Consultas PostgreSQL para SigNoz

La migración `20261215200000_telemetria_consultas_postgresql.sql` añade
`telemetry_query_snapshot()`, exclusiva de `service_role` y sin argumentos.
Conserva la comprobación conjunta del rol SQL y del contexto de autenticación,
`SECURITY DEFINER`, el `search_path` cerrado y los límites de tiempo del
muestreo de salud. No concede roles generales de monitorización.

Lee `pg_stat_statements` de la base conectada y devuelve como máximo 20
entradas de nivel superior, ordenadas por tiempo de ejecución acumulado. Solo
incluye operaciones de los roles `authenticated` y `service_role`; excluye
las consultas del muestreador, comandos administrativos, configuración directa
y textos mayores de 16 KiB. Agrupa el mismo `queryid` de ambos roles: suma
ejecuciones, filas y duración; calcula la media ponderada, el máximo y el inicio
más antiguo. No devuelve nombres de usuarios, resultados de consultas ni filas
del inventario. Las filas contabilizadas por un wrapper de PostgREST pueden
representar su resultado agregado, no el número de equipos que contiene.

El texto de la consulta es exclusivamente material interno para el saneador del
servidor: **no debe registrarse ni enviarse directamente a SigNoz**. Aunque
PostgreSQL suele sustituir constantes por parámetros, puede conservar literales
y comentarios. El saneador del servidor debe eliminar esos contenidos y rechazar
las sentencias que no pueda procesar con seguridad antes de exportarlas.

Son estadísticas acumuladas de consultas completadas, no un registro individual
de cada ejecución ni una auditoría de cambios. No incluyen necesariamente las
sentencias internas de las RPC. Una entrada puede salir del top 20 o ser
descartada por PostgreSQL; los contadores pueden reiniciarse. Se publican el
reinicio general y el inicio de cada entrada para que el muestreador no mezcle
periodos. La agregación de roles no permite reconstruir reinicios parciales
independientes con exactitud. El identificador de consulta tampoco se presume
estable entre restauraciones o versiones mayores.

Requiere la extensión de PostgreSQL 17 con `stats_since` (versión 1.11), cargada
por Plataforma, y visibilidad del propietario de la función sobre las
estadísticas. La migración no instala extensiones, modifica la configuración,
reinicia PostgreSQL ni borra estadísticas. Si faltan esos requisitos, responde
`available=false` y una lista vacía. Los permisos de aplicación siguen cerrados.

`tests/rls/telemetria-consultas.test.ts` comprueba la función real y una extensión
aislada en PGlite con datos sintéticos: permisos, normalización, exclusiones,
disponibilidad, orden, límite y ausencia de reinicios del historial de consultas.
Referencia: [pg_stat_statements en PostgreSQL 17](https://www.postgresql.org/docs/17/pgstatstatements.html).
