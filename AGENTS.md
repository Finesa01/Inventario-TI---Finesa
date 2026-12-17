## Decisiones técnicas

- Reglas de negocio críticas (paz y salvo, cambios de estado de equipos, serie inmutable, anulación) viven en triggers/RPC de Postgres — la interfaz no es la frontera de seguridad.
- Roles en `user_roles` y permisos por acción en `user_permisos`; `has_permiso()` se usa en RLS — evita escalación de privilegios.
- Un único `superadmin` gobierna administradores y consulta/exporta auditoría; no es personal operativo (`is_staff`) ni tiene `my_owner_id()` operativo. Los administradores tienen operación completa y gestionan todos los auxiliares de su ecosistema.
- Firma y PDF se generan en servidor (`src/lib/firmas.server.ts`, pdf-lib) con cliente admin; los tokens de firma solo son accesibles por el servidor — aislamiento de enlaces remotos.
- `auditoria` es inmutable (trigger bloquea UPDATE/DELETE); acciones con cliente admin registran el actor manualmente — trazabilidad completa.
- Empleados ingresan con cédula + PIN de 4 dígitos vía `ingresoEmpleado` (servidor); la contraseña interna es un HMAC del PIN con un secreto del servidor y hay bloqueo de 15 min tras 5 fallos — impide adivinar PINs desde el navegador.
- El historial de equipos lo escribe el trigger `equipos_after_update`; las funciones que cambian estado pasan contexto con `app.hist_evento`, `app.hist_detalle` y `app.acta_id` — una sola línea de tiempo sin duplicados.
- La firma del técnico se guarda en `profiles.firma_path` y se copia al acta al crearla (`actas.tecnico_firma_path`) — cambios posteriores de firma no alteran actas emitidas.
- Multi-ecosistema: los datos se aíslan vía `owner_id` en empleados/equipos/actas/catalogo_items/user_roles; `my_owner_id()` resuelve el `user_roles.owner_id` explícito del admin o auxiliar activo. El ecosistema se conserva al reemplazar al administrador: no equivale necesariamente al UUID del usuario actual. Usar el ecosistema para propiedad y `userId` para autoría; nunca usar `is_staff()` solo para visibilidad de datos de negocio.
- `superadmin` se inicializa exclusivamente mediante SQL controlado. Altas de administradores mediante RPC de servidor autorizada por el superadministrador; nunca aceptar un rol desde el navegador. Roles exclusivos por identidad, varios administradores y un único superadministrador. Se conserva la cédula única global. No relajar RLS ni reglas de negocio para habilitar una pantalla.
- El reabastecimiento usa `pedidos_compra`/`pedido_lineas`; la recepción pasa por la RPC `recibir_pedido_linea` (inserta equipos y cierra el pedido en una transacción) — evita recepciones inconsistentes. `solicitudes_reabastecimiento` queda solo lectura (histórico).
- Actas de cambio usan `acta_items.direccion` (entrega/devolucion) y `estado_destino`; `actas_after_update` aplica cada línea al firmar — una sola firma mueve ambos sentidos.
- Préstamos de contingencia: acta de entrega con `es_prestamo`; al firmar se copia `prestamo_hasta` al equipo y la devolución lo limpia — así se detectan préstamos vencidos.
- Reportes de falla y certificaciones solo se escriben vía RPC (`reportar_falla`, `atender_falla`, `certificar_equipos`) — el empleado no tiene permisos directos de escritura.
