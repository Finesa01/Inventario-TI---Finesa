# Jerarquía de usuarios y activación de USRINVTI

[Índice de documentación](README.md) · Procedimiento de la jerarquía recuperada.

## Responsabilidades

| Cuenta o rol              | Acceso                                                   | Gestión de usuarios                             |
| ------------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| `USRINVTI` — `superadmin` | Administradores, auditoría y preferencias personales     | Crear, suspender y reactivar administradores    |
| `admin`                   | Operación completa del inventario, sin auditoría general | Crear y gestionar los auxiliares y sus permisos |
| `auxiliar`                | Consultas y acciones autorizadas por sus permisos        | No administra cuentas                           |

El único superadministrador previsto es **USRINVTI**, vinculado a `servicios@finesa.com.co`. Inicia en **Administradores**. No opera equipos, empleados, actas, catálogos, cargas ni reportes del inventario; tampoco tiene firma técnica o búsqueda operativa. Puede consultar y exportar la auditoría de su ámbito, pero no modificarla ni eliminarla. Su cuenta no se puede sustituir, suspender ni cambiar de rol desde las pantallas de administración.

Los administradores tienen permisos operativos completos y fijos: no se configura una matriz de permisos para ellos. Comparten el inventario y la gestión de los auxiliares del mismo ecosistema; cada administrador conserva su propia identidad, firma y trazabilidad. No administran otros administradores ni consultan auditoría general. El historial operativo de equipos y actas sigue disponible.

Los auxiliares conservan permisos por acción. La cuenta de empleado y su eventual portal son un mecanismo separado; no conceden ninguno de estos roles administrativos. El portal permanece desactivado en esta entrega.

## Ingreso y consulta del directorio

El ingreso conserva el **microservicio AD existente**: el servidor valida las credenciales corporativas mediante ese servicio y después emite la sesión de Supabase. Tener una cuenta en AD no concede acceso al inventario; hace falta una identidad autorizada, activa y vinculada.

El superadministrador exige una sesión AD registrada. Las cuentas nuevas de administradores y auxiliares también se crean con acceso AD obligatorio. La aplicación no establece contraseñas locales para esas altas ni utiliza cargo, departamento o grupos devueltos por AD para asignar permisos.

Consultar el nombre, correo y estado de un usuario para darle de alta es una operación distinta del login. Utiliza el proveedor de consulta del directorio configurado por TI: PowerShell en Windows o LDAPS en Linux. El servidor repite esa consulta antes de crear la cuenta. Esto no cambia el proveedor de autenticación al ingresar.

## Crear, suspender o reactivar un administrador

1. Ingresar como USRINVTI mediante su usuario y contraseña corporativos y abrir **Administradores**.
2. Seleccionar **Nuevo administrador**, escribir el usuario AD y consultar sus datos.
3. Comprobar el nombre completo y correo obtenidos del directorio; son de solo lectura.
4. Confirmar el alta. La cuenta recibe el rol `admin` en el mismo ecosistema y accede con sus propias credenciales corporativas.
5. Antes de crear actas, el nuevo administrador registra su firma técnica en Configuración.

Una identidad AD ya vinculada no se duplica ni se promueve automáticamente. No se envía una invitación ni se crea una contraseña local. Si el alta devuelve un resultado incierto, actualizar la lista antes de reintentar y solicitar revisión a TI si la cuenta no aparece.

Para retirar el acceso, utilizar **Suspender**: conserva la cuenta, los registros y los auxiliares, y revoca las sesiones. **Reactivar** permite un nuevo ingreso corporativo, sin recuperar sesiones anteriores. Estas acciones no eliminan usuarios ni documentos históricos.

## Crear y administrar auxiliares

Un administrador abre **Auxiliares y permisos → Nuevo auxiliar**, consulta el usuario AD y selecciona sus permisos. El nombre y correo proceden del directorio. Todos los administradores del mismo ecosistema pueden gestionar esos auxiliares, aunque otro administrador haya realizado el alta.

Para cambiar sus funciones, modificar los permisos. Para retirar el acceso, suspender la cuenta. La suspensión no borra sus movimientos. La [matriz de permisos](roles-y-seguridad.md#permisos-del-auxiliar) describe las acciones delegables.

## Activación inicial por TI

Este procedimiento modifica privilegios y debe ejecutarse en una ventana de cambio, después de preparar un respaldo consistente de base de datos, archivos y configuración. Conservar juntos el respaldo y la versión de código compatible. La documentación no acredita que la activación ya se haya realizado en un entorno concreto.

1. Detener las escrituras de la aplicación y verificar el respaldo antes de migrar.
2. Aplicar las migraciones mediante el procedimiento habitual con checksums. La incorporación del enum `superadmin` debe terminar antes de aplicar las políticas que lo usan. No editar migraciones ya aplicadas.
3. Verificar la identidad **preexistente** de USRINVTI: usuario Auth, perfil y vínculo `ad_identidades.usuario_ad='usrinvti'`, perfil y vínculo activos, correo `servicios@finesa.com.co` coincidente en Auth y perfil, y rol `admin` con un `owner_id` válido. Si ya tiene rol `superadmin`, el script reconoce ese estado.
4. Ejecutar explícitamente [bootstrap-superadmin.sql](../deploy/platform/bootstrap-superadmin.sql) como operador de PostgreSQL de confianza. No ejecutarlo mediante las credenciales del navegador ni como una llamada genérica del cliente de servicio.
5. Arrancar el código compatible, iniciar una sesión corporativa nueva de USRINVTI y crear los administradores operativos desde **Administradores**.
6. Verificar el acceso por rol y la conservación de cuentas, permisos, documentos, firmas y autores antes de habilitar las escrituras.

En Linux, desde el checkout de la versión a instalar y con `FINESA_CONFIG_DIR` definido:

```bash
bash deploy/platform/finesa.sh compose exec -T db \
  psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
  < deploy/platform/bootstrap-superadmin.sql
```

En la instalación local Windows, con su contenedor PostgreSQL iniciado:

```powershell
Get-Content -Raw -Encoding UTF8 deploy/platform/bootstrap-superadmin.sql |
  docker exec -i supabase-db psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
```

El script no crea cuentas, no consulta contraseñas y no cambia el UUID ni el ecosistema. Rechaza una identidad incompleta, un correo diferente u otro superadministrador. Al convertir el rol revoca las sesiones anteriores, retira permisos operativos extra y registra la activación. Si USRINVTI ya es el superadministrador previsto, no repite esos cambios. Las migraciones no promueven usuarios automáticamente.

Una instalación vacía necesita primero el aprovisionamiento administrativo privado de esa identidad por TI. Restaurar una instalación existente conserva sus identificadores y vínculos; no recrear personas, inventar credenciales ni reutilizar UUID históricos. El comando `node scripts/local.mjs admin` está retirado y no sustituye este procedimiento.

## Comprobación y recuperación

Comprobar que USRINVTI abre Administradores y Auditoría y rechaza rutas operativas; que un administrador opera el inventario y gestiona auxiliares, pero no abre Auditoría ni Administradores; y que un auxiliar solo ejecuta acciones concedidas. Revisar también suspensión, nuevo ingreso y trazabilidad con cuentas de prueba autorizadas. La verificación del login real depende del microservicio AD y de las credenciales del entorno.

Las comprobaciones del navegador complementan RLS, las RPC y los controles del servidor. Ocultar una opción no autoriza ni bloquea por sí solo una operación en base de datos.

Ante una regresión, detener las escrituras y recuperar código, datos, archivos y configuración compatibles siguiendo la [guía de despliegue](despliegue-plataforma.md). No arrancar código anterior contra la nueva jerarquía ni relajar permisos para hacerlo funcionar. Conciliar los movimientos posteriores al respaldo antes de restaurar. No almacenar contraseñas ni copias de datos en Git o en esta documentación.
