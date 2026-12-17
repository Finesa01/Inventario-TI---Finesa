# Roles y seguridad

[Índice de documentación](README.md) · Jerarquía actualizada el 17 de diciembre de 2026.

## Identidades y alcance

| Rol          | Acceso                                                                        | Administración                                                            |
| ------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `superadmin` | Administradores, auditoría y ajustes personales; sin operación del inventario | Único: USRINVTI. Crea, suspende y reactiva administradores                |
| `admin`      | Operación completa del inventario, sin auditoría general                      | Gestiona los auxiliares y sus permisos; no administra otras cuentas admin |
| `auxiliar`   | Panel, consulta de equipos/empleados y módulos según permisos                 | Un administrador crea y gestiona su cuenta                                |
| `empleado`   | `/mi-portal` y `/ajustes`, cuando su portal esté habilitado                   | No administra cuentas ni recibe permisos de personal                      |

La [guía de jerarquía](jerarquia-usuarios.md) explica las altas y el bootstrap de USRINVTI. Solo esa activación inicial requiere SQL de confianza sobre una identidad corporativa preexistente y verificada. Las altas posteriores de administradores se realizan desde su pantalla mediante funciones de servidor autorizadas; no existe registro público.

Una cuenta inactiva o sin rol válido no obtiene acceso funcional. La pantalla de ingreso ofrece solo AD y exige una vinculación explícita. Pueden persistir credenciales locales de instalaciones anteriores, pero no satisfacen la autorización de una cuenta que requiere AD. La función histórica de cédula y PIN del empleado es independiente y no aparece en el ingreso principal; tampoco concede permisos administrativos.

El ingreso usa el microservicio AD y exige una vinculación explícita de `ad_identidades.usuario_ad` con un usuario de Auth autorizado. La tabla tiene RLS y carece de permisos directos para `anon` y `authenticated`, incluidos los administradores que usan el navegador. Solo TI mediante SQL o las operaciones autorizadas del servidor pueden administrarla. No hay alta automática al ingresar ni vinculación inferida del correo devuelto por AD. Los atributos `rol` y `grupo` del microservicio son cargo y departamento; nunca conceden permisos del inventario. La consulta de nombre/correo para dar de alta usuarios es independiente del login.

Antes de emitir sesión se validan la vinculación activa, `usuario_habilitado`, los roles, el estado de Auth y la habilitación del portal si corresponde. La vinculación y el estado se comprueban nuevamente después de emitir la sesión; un fallo de identidad o auditoría provoca su revocación. El servidor genera y consume un token de un solo uso de Auth sin enviar correo ni cambiar la contraseña local. La contraseña AD solo se usa durante la petición y no se guarda. Los intentos están limitados por IP (10 en 5 minutos) y usuario (5 en 15 minutos), en memoria del proceso; no se reintenta automáticamente contra AD.

El superadministrador exige siempre una sesión AD registrada. Las nuevas cuentas admin y auxiliar tienen `profiles.acceso_ad_obligatorio=true`; la política `ad_politica.admin_obligatorio` conserva el control sobre administradores anteriores que no tengan ese indicador. Cada ingreso AD registra el `session_id` de Auth en `ad_sesiones`, exclusivamente desde el servidor después de validar credenciales, identidad y autorización. RLS, Storage y los helpers usados por las RPC verifican esa sesión, su vigencia y la vinculación activa. Una sesión local, de recuperación o anterior a AD no satisface el requisito. Eliminar un vínculo no elimina la obligación de AD; no se pueden establecer contraseñas locales desde la administración. Las cuentas antiguas sin vínculo y los empleados requieren revisión de TI.

AD verifica las credenciales al ingresar. La sesión resultante se renueva mediante Supabase conservando su `session_id`; no hay consulta continua al directorio. Las cuentas que requieren AD necesitan un registro AD vigente de menos de ocho horas; renovar el token no sustituye un nuevo ingreso al vencer esa vigencia. Desactivar la vinculación bloquea el acceso de esas sesiones. Suspender una cuenta en el inventario o cambiar su rol/ecosistema revoca sus sesiones. La integración no es SSO de Windows ni incorpora MFA del directorio. La política de administradores anteriores solo debe activarse después de comprobar su ingreso AD real, siguiendo la guía de operación.

Los registros de negocio se aíslan por `owner_id`. Los administradores del mismo ecosistema comparten el inventario y todos sus auxiliares; `owner_id` no crea un inventario privado para cada nuevo administrador. `my_owner_id()` conserva el alcance operativo de admin/auxiliar. El superadministrador utiliza un alcance separado para gobierno y auditoría, sin acceso a tablas operativas. Un índice limita el sistema a un superadministrador y otro impide varios roles para una misma identidad; ya no existe el límite de un único admin operativo.

## Permisos del auxiliar

| Identificador                | Alcance principal                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `equipos_editar`             | Alta y edición de equipos, cambios autorizados de estado, alistamiento y atención de fallas    |
| `reabastecimiento_gestionar` | Pedidos, recepción y mínimos de stock                                                          |
| `proveedores_editar`         | Proveedores, artículos asociados y recepción directa                                           |
| `cargas_masivas`             | Acceso a cargas Excel/CSV; las escrituras además quedan sujetas a los permisos de cada entidad |
| `empleados_editar`           | Gestión de empleados, retiro/reactivación y acceso por PIN                                     |
| `actas_entrega`              | Creación de entregas y préstamos                                                               |
| `actas_devolucion`           | Creación de devoluciones                                                                       |
| `firmas_capturar`            | Envío y reenvío de actas al correo corporativo                                                 |
| `repositorio_ver`            | Repositorio y descarga de actas                                                                |
| `estadisticas_ver`           | Estadísticas y sus exportaciones                                                               |
| `reportes_exportar`          | Reportes y exportaciones                                                                       |
| `catalogos_editar`           | Gestión de catálogos maestros                                                                  |

Un cambio requiere entrega y devolución. Poder entrar al formulario de actas no concede ambas acciones. Los detalles de acta admiten acceso del personal con alguno de los permisos de repositorio, entrega, devolución o captura; cada operación conserva su propia autorización.

**Auxiliares y permisos** es exclusivo del administrador operativo. **Administradores** y **Auditoría** son exclusivos del superadministrador. La corrección de series, la baja de equipos y la anulación de actas siguen siendo acciones del administrador operativo. Los permisos de un admin son completos y fijos; no puede delegar la administración de cuentas ni el acceso a auditoría mediante la matriz de auxiliares. La visibilidad de botones no sustituye las comprobaciones en servidor y base de datos.

Los permisos se obtienen de `user_permisos` y, para permisos adicionales, de `auth.users.app_metadata.permisos_extra`. La RPC `reemplazar_permisos_usuario` mantiene ambas representaciones. No modificar únicamente una fuente ni colocar permisos en metadatos editables por el propio usuario.

## Controles implementados

- **Sesiones:** `getUser()` valida la identidad; la consulta del perfil y permisos se reutiliza durante 30 segundos para navegación. El cambio de cuenta y el cierre de sesión limpian las consultas. Las operaciones vuelven a comprobar autorización.
- **Servidor:** las funciones protegidas reciben un Bearer token y aplican `requireSupabaseAuth`. El cliente administrativo se utiliza solo en servidor, con comprobaciones de alcance antes de actuar.
- **PostgreSQL:** RLS, triggers y RPC controlan acceso, referencias entre ecosistemas, estados, documentos e integridad transaccional. No basta con usar `is_staff()` para filtrar datos de negocio.
- **PIN:** se deriva una contraseña mediante HMAC-SHA256 con `SUPABASE_SERVICE_ROLE_KEY`. Hay reservas serializadas de intento y bloqueo de 15 minutos tras cinco fallos. La clave original debe conservarse durante una recuperación.
- **Red:** el servidor usa la dirección TCP real y los CIDR autorizados; no concede acceso por `X-Forwarded-For` o `X-Real-IP`. Sin redes configuradas permite solo loopback; configuración inválida o IP ausente produce 403.
- **Firmas:** los tokens no se consultan directamente desde el cliente de base de datos. El servidor envía el enlace al correo corporativo; el personal no recibe el token. La vigencia es de 72 horas y el consumo se confirma junto con la aceptación expresa. La solicitud conserva una versión del documento y se invalida si cambia.
- **Archivos:** los buckets son privados y las descargas utilizan mecanismos autorizados y enlaces temporales. Las imágenes de firma se validan por formato PNG, estructura, dimensiones y límites de tamaño.
- **Evidencia:** auditoría bloquea UPDATE/DELETE; las actas firmadas conservan documento y hash. Las operaciones administrativas registran explícitamente al actor cuando corresponde.

## Límites operativos

La política de inmutabilidad protege las operaciones contempladas por la aplicación y sus roles; no equivale a un servicio externo de custodia ni elimina la capacidad de administración de infraestructura. El hash identifica el contenido del PDF; no debe describirse como certificado digital emitido por una autoridad certificadora.

La prueba de firma LAN utiliza HTTP y acceso directo al servidor. El despliegue definitivo necesita una configuración de HTTPS y red validada para ese entorno. La restricción por IP debe revisarse antes de introducir proxies, balanceadores o túneles. El rango de VPN no se deduce de que una dirección sea privada.

No guardar claves de servicio en variables `VITE_`, Git o documentación. Proteger también respaldos y `administrador-local.json`, ya que contienen credenciales. Una rotación de la clave de servicio requiere evaluar el impacto sobre las contraseñas derivadas de los PIN.

**Fuentes:** [permisos](../src/lib/constantes.ts), [acceso por ruta](../src/lib/route-access.ts), [identidad](../src/lib/me.ts), [middleware](../src/integrations/supabase/auth-middleware.ts), [PIN](../src/lib/acceso-empleado.server.ts), [red](../src/lib/network-access.server.ts) y [migraciones](../supabase/migrations/).
