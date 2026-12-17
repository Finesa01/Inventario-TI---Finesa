# Instalación y operación local

[Índice de documentación](README.md) · Revisión: 24 de noviembre de 2026.

La gestión de cuentas sigue la [jerarquía de USRINVTI, administradores y auxiliares](jerarquia-usuarios.md). El apartado de altas administrativas se actualizó el 17 de diciembre de 2026; no presupone que esa activación se haya realizado en el entorno.

## 1. Requisitos y distribución

La configuración del proyecto utiliza **Node 24**, **Bun 1.4.4**, Git y Docker con contenedores Linux y Compose **2.24.4 o superior**. Estas son las versiones de referencia del proyecto, no una recomendación de versiones más recientes. Los comandos de esta guía se ejecutan desde `Finesa-Project`, salvo el bloque inicial de descarga.

Se necesita conexión a Internet para descargar repositorios, dependencias e imágenes. El funcionamiento local de inventario y firmas no requiere consultas externas de IP con la configuración `LOCAL_ONLY`. Docker y la aplicación deben seguir funcionando para utilizar el sistema.

| Ubicación                          | Contenido                                                                   |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `Finesa-Project`                   | Código, migraciones, pruebas, scripts y documentación                       |
| Carpeta hermana `supabase-runtime` | Fuente oficial de la distribución Docker de Supabase fijada por el proyecto |
| `%LOCALAPPDATA%\FinesaInventario`  | Configuración de instalación y credenciales, fuera del repositorio          |
| Volúmenes de Docker                | PostgreSQL, archivos de Storage y configuración persistente                 |
| `.output`                          | Aplicación compilada para la instalación                                    |

En Linux la ubicación predeterminada es `~/.local/share/FinesaInventario`. En Windows el resolvedor también reconoce instalaciones bajo `%LOCALAPPDATA%\Packages\OpenAI.Codex_*\LocalCache\Local\FinesaInventario` y resuelve su ruta física para Docker.

`FINESA_LOCAL_DIR` permite elegir una instalación existente. No crea una segunda instalación independiente: se usan nombres fijos de contenedores y volúmenes y se verifica su correspondencia con las claves locales. No ubicar la configuración ni los respaldos en OneDrive.

## 2. Instalación desde cero

Ejecutar desde una carpeta que contendrá ambos repositorios. Si ya existe una instalación con datos, utilizar el procedimiento de actualización, no repetir la preparación.

```powershell
git clone https://github.com/Roddy0823/Inventario-Finesa-Local-.git Finesa-Project
git clone --filter=blob:none --no-checkout https://github.com/supabase/supabase.git supabase-runtime
git -C supabase-runtime sparse-checkout init --cone
git -C supabase-runtime sparse-checkout set docker
git -C supabase-runtime checkout bc27d2661edd09a5d0b8d76ce33da6d4071a756e
Set-Location Finesa-Project
bun install --frozen-lockfile
node scripts/local.mjs prepare
node scripts/local.mjs up
node scripts/local.mjs migrate
```

Supabase debe estar en `self-hosted/v0.8.3`, revisión `bc27d2661edd09a5d0b8d76ce33da6d4071a756e`. `prepare` comprueba esa revisión, genera claves y copia la configuración. Rechaza sobrescribir una instalación preparada o crear claves incompatibles con volúmenes existentes.

La base vacía no crea usuarios. El comando `node scripts/local.mjs admin` está retirado y no debe utilizarse para crear una cuenta administrativa con contraseña local. TI debe preparar y verificar la identidad corporativa preexistente USRINVTI en Auth, perfil, vínculo AD y ecosistema, o conservarla mediante la restauración de una instalación existente. Con respaldo y las migraciones aplicadas, seguir el [bootstrap protegido](jerarquia-usuarios.md#activación-inicial-por-ti). Si la identidad no cumple las comprobaciones del script, detener la activación; no sustituirla por otra persona ni modificar UUID históricos.

Configurar el microservicio AD y el proveedor de consulta del directorio del [apartado 9](#9-acceso-con-active-directory). Después de preparar la identidad y activar la jerarquía, compilar y arrancar:

```powershell
node scripts/local.mjs build
node scripts/local.mjs serve
```

`serve` permanece en primer plano. Ingresar como USRINVTI por AD, comprobar Administradores y Auditoría y crear el primer administrador operativo desde la pantalla. Verificar con una cuenta autorizada que el administrador puede operar y gestionar auxiliares, pero no consultar auditoría; comprobar también los permisos de un auxiliar de prueba. No utilizar `local.mjs verify` como prueba de acceso de estos roles: es una comprobación histórica que depende de una contraseña local y no acredita sesión AD.

## 3. Inicio y apagado diario

1. Abrir Docker Desktop y esperar a que el motor esté listo.
2. Ejecutar `Iniciar-Finesa.cmd` o `node scripts/start-local.mjs`.
3. Mantener abierta la ventana del servidor y entrar en `http://localhost:8080`.

El iniciador comprueba servicios, APIs y Realtime; puede reutilizar una instancia saludable. Para diagnóstico previo sin iniciar servicios:

```powershell
node scripts/start-local.mjs --check
node scripts/local.mjs status
```

Para apagar, terminar primero el servidor de la aplicación con Ctrl+C en su ventana y luego ejecutar:

```powershell
node scripts/local.mjs stop
```

Los volúmenes se conservan. **No ejecutar `docker compose down -v`** para detener la instalación: elimina los volúmenes y puede destruir los datos.

| Dirección local          | Servicio                  | Acceso                                                                             |
| ------------------------ | ------------------------- | ---------------------------------------------------------------------------------- |
| `http://localhost:8080`  | Aplicación                | Cuenta del personal o portal habilitado                                            |
| `http://localhost:8000/` | Supabase Studio y gateway | Studio utiliza `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD` de la configuración local |
| `http://localhost:8025`  | Mailpit                   | Buzón de pruebas local                                                             |

Las credenciales de Studio no son las de la aplicación. Mailpit captura correos de recuperación; no realiza entrega de correo real.

## 4. Variables de configuración

La modalidad local inyecta las variables al compilar e iniciar; no requiere crear `.env` en el repositorio. Para desarrollo con una configuración distinta, la plantilla es [`.env.example`](../.env.example).

| Variable                                   | Consumidor                   | Función                                                                            |
| ------------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`                        | Cliente, durante compilación | Dirección de Supabase visible para el navegador                                    |
| `VITE_SUPABASE_PUBLISHABLE_KEY`            | Cliente, durante compilación | Clave pública de acceso sujeta a RLS                                               |
| `SUPABASE_URL`                             | Servidor                     | Dirección de Supabase                                                              |
| `SUPABASE_PUBLISHABLE_KEY`                 | Servidor                     | Cliente de acceso autenticado                                                      |
| `SUPABASE_SERVICE_ROLE_KEY`                | Solo servidor                | Operaciones administrativas y secreto para derivación del PIN                      |
| `LOCAL_ONLY`, `VITE_LOCAL_ONLY`            | Servidor/cliente             | Evitan consultas externas de IP en la modalidad local                              |
| `PUBLIC_SIGNATURE_ORIGIN`                  | Servidor                     | Origen usado al generar enlaces de firma; lo obtiene de `lan.json`                 |
| `INTERNAL_NETWORK_CIDRS`                   | Servidor                     | Redes autorizadas separadas por coma; vacío permite solo loopback                  |
| `FINESA_LOCAL_DIR`                         | Scripts                      | Ruta explícita de la instalación                                                   |
| `HOST`, `NITRO_HOST`, `PORT`, `NITRO_PORT` | Servidor local               | Escucha en loopback o todas las interfaces según la configuración LAN; puerto 8080 |

Cambiar variables del cliente requiere **recompilar**. Agregarlas solo al arrancar no corrige una compilación ya generada. Usar `node scripts/local.mjs build` para la instalación; `bun run build:check` produce una compilación de validación separada que no está preparada para iniciar sesión.

## 5. Actualización

Conservar una copia identificable del código anterior y obtener los cambios por el procedimiento de control de versiones del equipo. No sobrescribir modificaciones locales sin revisarlas.

1. Cerrar la aplicación, detener el stack y respaldar antes de aplicar la actualización.
2. Instalar las dependencias del lockfile y comprobar el código.
3. Iniciar servicios, aplicar migraciones pendientes, compilar y arrancar.

```powershell
node scripts/local.mjs stop
node scripts/backup-local.mjs
bun install --frozen-lockfile
bun run check
node scripts/local.mjs up
node scripts/local.mjs migrate
node scripts/local.mjs build
node scripts/start-local.mjs
```

`migrate` aplica los archivos en orden con control de checksum y registra cada migración en `finesa_local.migrations`. No editar una migración ya aplicada: agregar una nueva. Un conflicto de checksum o una validación de datos que falla debe investigarse; no borrar el historial ni datos para forzar el avance.

## 6. Respaldo y recuperación

El script de respaldo exige que los contenedores estén detenidos y PostgreSQL haya finalizado correctamente. Docker Desktop debe permanecer disponible para ejecutar los contenedores temporales de lectura.

```powershell
node scripts/local.mjs stop
node scripts/backup-local.mjs
```

El destino predeterminado es `backups/<marca-de-tiempo>` bajo la instalación. Se puede proporcionar una carpeta nueva explícita como argumento. El respaldo incluye configuración y claves, los volúmenes encontrados del proyecto y un `manifest.json` con los nombres, hashes SHA-256 e imagen de PostgreSQL. Comprueba la lectura completa de cada tar/gzip.

Conservar juntos `config`, los archivos `.tar.gz` y `manifest.json`. Mantener una copia protegida en otro medio conforme a la política de TI. Copiar el repositorio o la carpeta `.output` no respalda los equipos, empleados, documentos ni cuentas.

**No existe un comando de restauración automatizado en los scripts revisados.** La comprobación de archivos no demuestra que la base restaurada arranque. El responsable de infraestructura debe ensayar una recuperación en un entorno aislado antes de considerar el respaldo apto para continuidad:

1. Verificar hashes contra el manifiesto y disponer de la imagen/versiones originales.
2. Preparar un destino aislado, sin sobrescribir la instalación operativa. Los scripts locales no crean dos instalaciones independientes mediante un simple cambio de carpeta.
3. Recuperar la configuración original y los volúmenes con servicios detenidos, mediante un procedimiento de infraestructura revisado para ese destino.
4. Conservar propietarios, permisos, correspondencia de volúmenes y claves. No generar nuevas claves sobre los datos recuperados.
5. Iniciar y comprobar Auth, RLS, lectura de inventario, firmas/PDF, Storage, portal y recepción de prueba.
6. Registrar fecha, responsable, resultado y tiempo real de recuperación antes de autorizar un cambio de servicio.

Estos pasos definen la validación necesaria; no son instrucciones ejecutables de extracción de volúmenes. No se ha verificado un ensayo de restauración como parte de esta documentación. Volver al código anterior tampoco revierte automáticamente migraciones o datos.

## 7. Firma en red interna

La configuración opcional `lan.json` vive dentro de la carpeta de instalación. Su estructura es:

```json
{
  "signatureOrigin": "http://IP-ACTUAL-DEL-EQUIPO:8080",
  "allowedNetworks": [
    "172.18.150.0/23",
    "172.18.126.0/23",
    "10.10.70.0/24",
    "10.10.40.0/24",
    "10.10.60.0/24",
    "10.10.50.0/24"
  ]
}
```

El valor `IP-ACTUAL-DEL-EQUIPO` es un marcador que debe reemplazarse por la IPv4 del adaptador corporativo. Las seis redes están confirmadas: Artemis, Artemis II y los cuatro segmentos VPN/VPS. No añadir otros rangos. Para producción con HTTPS y acceso remoto a toda la aplicación, seguir la [guía de Plataforma](despliegue-plataforma.md).

Con esa configuración el servidor escucha en todas las interfaces, pero acepta únicamente loopback y redes autorizadas. El origen de firma se verifica contra las direcciones locales antes de emitir el enlace. Supabase y Studio continúan vinculados a `127.0.0.1`; por eso esta modalidad no habilita el uso remoto completo de la administración o del portal.

La regla de Windows `Finesa-Firmas-LAN` restringe 8080 al perfil Dominio, dirección local y subred autorizada. Para actualizar únicamente la IP de una regla **ya existente**, ejecutar PowerShell como administrador:

```powershell
.\scripts\repair-signature-firewall.ps1 -LocalAddress "IP-ACTUAL-DEL-EQUIPO"
```

Actualizar también `lan.json`, reiniciar la aplicación y generar enlaces nuevos. La reparación no es un instalador general de firewall. Confirmar la política efectiva sin desactivar políticas corporativas. Para volver a operación exclusivamente local, retirar la configuración LAN, deshabilitar la regla y reiniciar.

Probar desde otro equipo autorizado que el enlace permite revisar y firmar, y desde una red no autorizada que el acceso se rechaza. HTTP corresponde solo a esta prueba interna. Un despliegue definitivo necesita HTTPS, dirección estable, URLs coherentes y revisión del control por IP si se agrega un proxy.

## 8. Diagnóstico

| Síntoma                                         | Comprobación y acción                                                                                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker devuelve `500` en `_ping`                | Reiniciar Docker Desktop, esperar disponibilidad y repetir `--check`                                                                                                                    |
| No abre el puerto 8080                          | Revisar la ventana del servidor y que no haya otra aplicación ocupando el puerto                                                                                                        |
| No encuentra la instalación                     | Usar el resolvedor del iniciador; verificar `FINESA_LOCAL_DIR` sin regenerar claves                                                                                                     |
| Credenciales/volúmenes no corresponden          | Detener el intento y localizar la configuración original; no preparar claves nuevas                                                                                                     |
| Studio queda cargando                           | Revisar Basic Auth; para instalaciones anteriores ejecutar `node scripts/fix-studio-auth.mjs` y reiniciar el contenedor `supabase-envoy`, después abrir una ventana nueva desde la raíz |
| No llega el correo de recuperación              | Consultar Mailpit local; la instalación no entrega correo corporativo                                                                                                                   |
| HTTP 403 desde otro equipo                      | Revisar IP TCP, CIDR, perfil de red y firewall; las cabeceras de proxy no autorizan acceso                                                                                              |
| Enlace remoto vencido o con IP anterior         | Revisar `lan.json` y dirección del adaptador; reiniciar y generar enlace nuevo                                                                                                          |
| Compilación rechaza variables públicas ausentes | Compilar con `node scripts/local.mjs build`                                                                                                                                             |
| Lista conserva información tras error           | Reintentar y revisar servicios; los datos mostrados pueden ser la última lectura exitosa                                                                                                |
| Migración rechazada                             | Leer el error, revisar checksum o datos incompatibles y corregir con un procedimiento trazable                                                                                          |

Para soporte, registrar fecha/hora, módulo, acción, mensaje exacto y resultado de `--check`/`status`. No adjuntar tokens de firma, PIN, claves ni archivos personales completos.

**Fuentes:** [scripts locales](../scripts/local.mjs), [iniciador](../scripts/start-local.mjs), [respaldo](../scripts/backup-local.mjs), [resolvedor](../scripts/local-runtime.mjs), [despliegue](../deploy/local.override.yml) y [control de red](../src/lib/network-access.server.ts).

## 9. Acceso con Active Directory

Implementado el 27 de noviembre de 2026 para **usuarios ya autorizados en el inventario**. El contrato se revisó en [API-AD-Finesa](https://github.com/Roddy0823/API-AD-Finesa/tree/02815400c7fb54c6b4a55e9857a02f598ac39d78): `POST /userinfo`, campos `usuario` y `password` cifrados, respuesta con `statusProcess: "success"` y el mismo `usuario`. El microservicio valida AD; Supabase continúa administrando la sesión y los permisos del inventario.

### Configuración privada

La prueba TCP a `SVR-AD01.Finesa.local:636` confirma conectividad LDAPS desde el equipo que la ejecuta. **No determina la URL HTTP/HTTPS del microservicio**, su funcionamiento desde otro host ni sus claves. Obtener de TI la URL completa terminada en `/userinfo` y los valores actuales de `finesa.encrypt.cipher-decrypt`, `finesa.encrypt.key-decrypt` y `finesa.encrypt.vector-ini` del servicio. No pegarlos en conversaciones ni en Git.

En la carpeta de configuración mostrada por `iniciar-finesa.cmd`, crear `ad.env` (junto a `lan.json`, fuera del repositorio):

```dotenv
AD_ENABLED="false"
AD_API_URL=""
AD_CIPHER=""
AD_AES_KEY=""
AD_AES_IV=""
AD_ALLOW_HTTP_FINESA="false"
```

Completar los valores en ese archivo privado. Plataforma confirmó que el microservicio solo usa HTTP: configurar `AD_API_URL="http://10.238.56.132:8129/userinfo"` (o el alterno autorizado `http://10.240.42.243:8127/userinfo`) y `AD_ALLOW_HTTP_FINESA="true"`. La aplicación rechaza cualquier otro destino HTTP. El adaptador actual soporta `AES/CBC/PKCS5Padding`; confirmarlo con TI antes de configurarlo. La clave y el IV son texto UTF-8 tal como los utiliza Java, no valores hex/Base64 que deban decodificarse. La clave debe ocupar 16, 24 o 32 bytes y el IV exactamente 16 bytes. Si el servicio usa otro algoritmo, adaptar y probar el contrato antes de activar AD. Las credenciales se cifran con las sustituciones Base64 del servicio (`+` → `|`, `/` → `_`, `=` → `-`). La contraseña no se recorta.

Para certificados emitidos por una CA corporativa, configurar `NODE_EXTRA_CA_CERTS` en el entorno del proceso Node con el archivo PEM de confianza antes de iniciarlo. No desactivar la validación TLS. `ad.env` solo admite las variables AD documentadas; no permite sobrescribir claves Supabase ni opciones de Node. El respaldo completo incluye `ad.env`, que debe tratarse como secreto.

El cifrado AES de la solicitud no autentica la respuesta HTTP. Por eso el servidor debe comunicarse únicamente con el microservicio aprobado mediante la red interna, y el firewall debe limitar la salida a su IP y puerto. Sigue existiendo riesgo si un intermediario puede modificar el tráfico; Plataforma deberá incorporar TLS al microservicio para eliminarlo. HTTP en loopback solo se admite para desarrollo local. Los valores reales de cifrado permanecen fuera del repositorio.

### Vincular una cuenta existente

Aplicar `node scripts/local.mjs migrate`. Desde una sesión SQL de TI, identificar el UUID de una cuenta ya autorizada (comprobar perfil activo, rol, permisos y correo confirmado de Auth). Vincular el `sAMAccountName` exacto, en minúsculas y sin dominio:

```sql
-- Reemplazar ambos marcadores tras verificar la identidad de la persona.
insert into public.ad_identidades (usuario_ad, user_id)
values ('usuario.de.red', 'UUID-DE-LA-CUENTA-EXISTENTE'::uuid);

-- Impedir nuevos ingresos por AD para esa vinculación:
update public.ad_identidades set activo = false
where usuario_ad = 'usuario.de.red';
```

No deducir el vínculo automáticamente del nombre o correo de AD. Una cuenta solo tiene una vinculación; una identidad AD solo corresponde a una cuenta del inventario. Este paso no crea usuarios ni asigna roles. Las cuentas sin rol, suspendidas o de empleados con el portal deshabilitado no pueden ingresar. Rehabilitar una vinculación existente requiere revisar la identidad antes de cambiar `activo` a `true`.

### Activación y prueba

Una vez configurado el servicio y las vinculaciones, cambiar `AD_ENABLED="true"`. Compilar esta versión con `node scripts/local.mjs build` y reiniciar la aplicación. Cambios posteriores de `ad.env` requieren reiniciar el servidor, sin recompilar. Mantener el archivo privado también en el equipo donde se ejecuta el servidor.

Probar **Acceso al sistema** con una cuenta vinculada y confirmar que mantiene sus módulos y permisos. Probar los rechazos mediante pruebas automatizadas; evitar intentos de contraseña incorrecta contra AD que puedan bloquear cuentas corporativas. Si falta configuración o el algoritmo es incompatible, la interfaz muestra acceso corporativo no disponible. La pantalla no ofrece acceso local como alternativa. Los administradores se dan de alta desde la sesión de USRINVTI; los auxiliares, desde la sesión de un administrador. Ambas altas vinculan el usuario AD sin contraseña local. Aplicar todas las migraciones de la versión, incluidas auxiliares AD y jerarquía, antes de desplegar el código compatible.

El microservicio sigue validando las credenciales al ingresar, pero no ofrece búsqueda de directorio sin contraseña. Para consultar usuarios durante el alta, el servidor local Windows utiliza `Get-ADUser` con la identidad de Windows que ejecuta Node. Esa cuenta debe poder leer nombre, correo y estado en AD y tener el módulo de PowerShell `ActiveDirectory` (RSAT). El formulario muestra los datos como solo lectura y el servidor vuelve a consultarlos al crear; si no puede, no crea la cuenta. En Linux, la consulta se configura por LDAPS según la guía de Plataforma. Este proveedor de búsqueda no reemplaza el microservicio de login. Las cuentas antiguas sin vínculo y los empleados requieren revisión por TI.

El formulario exige HTTPS o localhost; el servidor rechaza credenciales del navegador por HTTP desde la LAN. El proxy de Plataforma termina TLS y reemplaza las cabeceras reenviadas. La URL HTTP interna del microservicio AD y la URL HTTPS de la aplicación son configuraciones diferentes.

AD se verifica durante el ingreso; después la sesión se renueva con Supabase. No se guardan contraseñas AD, no se envían correos de acceso y no se importan los atributos `rol`/`grupo` como permisos. La integración no incluye inicio automático de Windows ni MFA.

### Política AD para administradores anteriores

El requisito elegido es **acceso corporativo**. El superadministrador exige AD independientemente de la política y los administradores/auxiliares nuevos tienen `profiles.acceso_ad_obligatorio=true`. La política `ad_politica.admin_obligatorio`, instalada originalmente por `20261127190549_admin_solo_ad.sql`, permite exigirlo también a administradores anteriores que no tengan ese indicador. `AD_ENABLED=true` habilita el proveedor, pero no sustituye ninguno de esos controles de autorización. No cambiar la política para habilitar el bootstrap: seguir el procedimiento protegido de USRINVTI.

Después de un ingreso AD real satisfactorio del administrador y sin cerrar esa sesión, ejecutar desde SQL de TI:

```sql
update public.ad_politica set admin_obligatorio = true
where id and exists (
  select 1 from public.ad_sesiones s
  join auth.sessions a on a.id = s.session_id and a.user_id = s.user_id
  join public.ad_identidades i on i.usuario_ad = s.usuario_ad and i.user_id = s.user_id and i.activo
  join public.user_roles r on r.user_id = s.user_id and r.role = 'admin'
  where s.created_at > now() - interval '10 minutes'
)
returning admin_obligatorio;
```

Debe devolver una fila con `true`; cero filas significa que falta una sesión AD reciente de un administrador operativo. Verificar que esa sesión puede consultar el inventario y que una sesión local no satisface el requisito. Las sesiones locales anteriores también quedan sin acceso a los datos; los helpers de autorización protegen las funciones de servidor y las RPC. Un token obtenido mediante credenciales locales o recuperación no aporta la prueba AD. Los indicadores de acceso obligatorio de cuentas nuevas y el requisito del superadministrador siguen vigentes independientemente de esta política.

Para cuentas que requieren AD, desactivar `ad_identidades.activo` bloquea nuevos ingresos y el acceso con sus sesiones AD. La suspensión desde la gestión de usuarios revoca las sesiones. Desactivar únicamente `AD_ENABLED` impide nuevos ingresos AD; no es un mecanismo de suspensión y no elimina de inmediato las sesiones ya autorizadas. La contraseña corporativa se administra en AD. `local.mjs admin` está retirado; la comprobación histórica `local.mjs verify` no acredita el acceso administrativo mediante AD.

Una incidencia del proveedor no debe resolverse creando contraseñas administrativas locales ni relajando la jerarquía. Cualquier cambio de política por TI requiere evaluación explícita de las cuentas anteriores afectadas; desactivar `admin_obligatorio` no elimina la obligación del superadministrador ni `acceso_ad_obligatorio` de las cuentas nuevas. La aplicación no cambia esa política automáticamente. Para recuperar una versión anterior, seguir la restauración conjunta de código, datos, archivos y configuración compatible.
