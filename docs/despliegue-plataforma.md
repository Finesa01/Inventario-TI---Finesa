# Despliegue del inventario en Linux

Entrega basada en **fc79fc6**. Contiene la aplicación y Supabase en Docker Compose,
proxy Nginx HTTPS y consulta de usuarios por LDAPS. El ingreso sigue usando el
microservicio AD. Conserva aceptación de actas por correo, permisos y documentos históricos.
No requiere Node, Bun, PowerShell ni una sesión de Windows en el servidor.

La gestión de acceso utiliza la [jerarquía de USRINVTI, administradores y auxiliares](jerarquia-usuarios.md).
USRINVTI administra cuentas admin y consulta auditoría; los administradores comparten la
operación y la gestión de auxiliares. El ingreso mantiene el microservicio AD; LDAPS se usa
para consultar los datos de usuarios durante el alta. La activación de esta jerarquía es un
paso explícito y no queda acreditada por esta guía.

El código oficial se obtiene de [Finesa01/Inventario-TI---Finesa](https://github.com/Finesa01/Inventario-TI---Finesa).
Instalar Git en el servidor y seguir [Actualizaciones desde GitHub](actualizaciones-github.md)
para la primera descarga y todos los cambios posteriores. El ZIP de entrega sirve como
referencia; los despliegues se identifican por el commit completo aprobado en ese repositorio.

## Infraestructura que debe entregar Plataforma

| Requisito  | Configuración                                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Servidor   | Linux amd64, Docker Engine y Compose 2.24.4 o superior; referencia inicial 4 CPU, 8 GB RAM y 80 GB SSD, con capacidad adicional para archivos y respaldos |
| DNS        | Un nombre corporativo estable apuntando al servidor                                                                                                       |
| HTTPS      | Certificado con ese nombre en SAN, cadena completa y clave privada; renovar antes de vencer                                                               |
| Entrada    | TCP 443 desde los CIDR autorizados; ninguna publicación de PostgreSQL ni Supabase Studio                                                                  |
| Salida AD  | URL del microservicio, claves AES originales y ruta de red; LDAPS TCP 636 al controlador, DNS corporativo y CA de confianza                               |
| Directorio | Base DN y cuenta técnica con lectura de sAMAccountName, displayName, mail y userAccountControl; sin privilegios de administrador de dominio               |
| Correo     | Servidor SMTP aprobado, TCP 587, STARTTLS, buzón automatizacionti@finesa.com.co y contraseña privada                                                      |
| Operación  | Hora sincronizada, respaldos fuera del servidor, monitoreo, responsable de recuperación y renovación de certificados                                      |

La referencia de recursos procede de [Supabase](https://supabase.com/docs/guides/self-hosting/docker);
el tamaño definitivo depende del volumen de datos. La instalación es de un solo servidor:
no ofrece alta disponibilidad. El microservicio AD y el directorio son dependencias externas.

La aplicación, los enlaces de firma, los archivos y las API cliente solo admiten estas redes:

| Red        | CIDR autorizado |
| ---------- | --------------- |
| Artemis    | 172.18.150.0/23 |
| Artemis II | 172.18.126.0/23 |
| VPN / VPS  | 10.10.70.0/24   |
| VPN / VPS  | 10.10.40.0/24   |
| VPN / VPS  | 10.10.60.0/24   |
| VPN / VPS  | 10.10.50.0/24   |

`init` e `import-config` aplican la lista de `deploy/platform/corporate-networks.json`.
Al importar se conservan datos y claves, pero no se hereda una lista de redes antigua.
`--networks` se utiliza para pruebas aisladas; no ampliar los rangos en producción.
En instalaciones ya creadas, fijar en supabase.env antes del siguiente `up`:

```dotenv
INTERNAL_NETWORK_CIDRS='172.18.150.0/23,172.18.126.0/23,10.10.70.0/24,10.10.40.0/24,10.10.60.0/24,10.10.50.0/24'
```

Nginx rechaza cualquier otra IP en HTTPS, incluidas conexiones desde loopback. Las
comprobaciones internas de salud usan un puerto no publicado del proxy y las rutas
/health/live y /health/ready de la aplicación. No autorizan rutas de negocio ni una
IP loopback declarada en cabeceras. La instalación Windows conserva localhost para
el operador del equipo.

El firewall del servidor también debe limitar TCP 443 a estos seis rangos. Plataforma
debe conservar la IP origen al enrutar la VPN hacia Nginx; una VPN con NAT que presente
otra dirección será rechazada. No permitir rangos adicionales ni confiar en cabeceras
del navegador para resolverlo. Esta configuración no crea rutas ni conexiones VPN.

Los rangos Docker EDGE_SUBNET y BACKEND_SUBNET deben estar libres y no solaparse entre sí ni con redes corporativas, VPN
u otras redes Docker. PROXY_IP, API_GATEWAY_IP y APP_IP deben ser direcciones disponibles
y distintas dentro del rango, sin usar la puerta de enlace, dirección de red ni broadcast.
Solo PROXY_IP se confía
como proxy. No añadir todo el rango Docker a INTERNAL_NETWORK_CIDRS.

## Componentes y configuración

La entrada HTTPS sirve la aplicación y sus rutas /api/session, /api/backend/ y
/api/events. El navegador utiliza una sesión en cookie HttpOnly; el servidor actúa
como intermediario autenticado ante Supabase. Las rutas directas /auth/v1/,
/rest/v1/, /storage/v1/ y /realtime/v1/ se bloquean en Nginx.
PostgreSQL, Auth, REST, Storage, Realtime e imgproxy carecen de puertos publicados.
Studio y Meta están excluidos de la entrega de producción, incluido el perfil de
mantenimiento, hasta disponer de versiones revisadas y una validación específica.
La aplicación no monta el socket Docker.

Los servicios usan versiones oficiales de Supabase y una capa de parches del sistema
operativo, construida con `deploy/platform/services.Dockerfile`. Auth y Storage
tienen Dockerfiles específicos para sus dependencias corregidas. PostgreSQL pasa
de 17.6.1.136 a la imagen oficial 17.12.0.006: es una actualización menor, sin
cambiar la versión mayor 17 ni la arquitectura. La capa de parches verifica que
no cambie ningún archivo del almacén Nix de esa imagen, incluidos motor y
extensiones. La restauración inicial sigue exigiendo la imagen original exacta.
Sus configuraciones
se incluyen bajo deploy/platform/vendor con licencia y revisión de origen. No se necesita
descargar otro repositorio para arrancar. Las imágenes base y dependencias se descargan durante
la construcción; para un servidor sin Internet, Plataforma debe trasladarlas por su registro
privado o mediante docker save/load, conservando la identidad de PostgreSQL.
La entrega construye imágenes propias de aplicación, herramientas, proxy y servicios;
`RELEASE_TAG` identifica el conjunto. Las imágenes finales de aplicación y herramientas
no incluyen npm, npx ni Corepack. Para actualizar parches de una misma versión, utilizar
una etiqueta candidata nueva y reconstruir sin caché; conservar siempre los IDs de la
entrega aceptada. El resultado del escáner y las excepciones deben revisarse antes de habilitarla.

FINESA_CONFIG_DIR debe ser una carpeta absoluta fuera del repositorio, por ejemplo
/etc/finesa-inventario. Contiene:

- supabase.env: configuración de Compose, claves Supabase originales y contraseña PostgreSQL.
- app.env: secreto administrativo Supabase, claves AD y contraseñas LDAPS/SMTP. Solo se monta en la aplicación.
- ad-ca.pem: CA/cadena de confianza corporativa para Node y LDAPS.
- tls/fullchain.pem y tls/privkey.pem: certificado HTTPS y clave privada.
- nginx.conf y allowed.geo: generados por render a partir de la configuración.

La carpeta debe ser privada (0700), supabase.env y app.env 0600.
app.env pertenece al UID 1000, utilizado por el contenedor de la aplicación; init lo configura.
El administrador del host puede acceder a los secretos de Docker. No compartir salidas
de docker inspect ni docker compose config sin redactar; pueden contener credenciales.
La imagen y los argumentos de construcción contienen únicamente URL y clave **pública**.
Cambiar APP_ORIGIN o ANON_KEY exige reconstruir la aplicación; el arranque detecta discrepancias.
Nunca regenerar JWT_SECRET, SERVICE_ROLE_KEY ni claves de cifrado sobre datos existentes.

La consulta LDAPS exige TLS validado, CA corporativa y nombre del controlador coincidente
con su certificado. Busca un usuario exacto, rechaza ambigüedad/cuentas deshabilitadas y
no concede roles automáticamente. La cuenta técnica no se emplea para el login.
Plataforma confirmó que el microservicio de autenticación AD solo admite HTTP.
Configurar en `app.env` `AD_API_URL=http://10.238.56.132:8129/userinfo` (o el
endpoint alterno ya autorizado `http://10.240.42.243:8127/userinfo`) y
`AD_ALLOW_HTTP_FINESA=true`. `preflight` y la aplicación rechazan otros destinos,
puertos, rutas y nombres DNS para HTTP, y tampoco siguen redirecciones. El firewall
del servidor debe permitir salida hacia ese destino exacto únicamente por su
puerto; el microservicio no debe quedar accesible desde Internet. La respuesta
HTTP de AD no tiene autenticidad criptográfica: AES cifra los campos enviados,
pero no protege la respuesta contra un intermediario de red. Plataforma debe
aceptar y vigilar este riesgo o incorporar TLS al microservicio. El acceso del
navegador a la aplicación continúa mediante HTTPS; la consulta de usuarios al
directorio sigue usando LDAPS con CA validada.

### Cabeceras, sesión y límites

Nginx permite únicamente TLS 1.2 y TLS 1.3 y desactiva tickets TLS y datos tempranos.
Envía HSTS de un año, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
y `X-Frame-Options: DENY`, incluso en respuestas de error. HSTS incluye
`includeSubDomains`; Plataforma debe confirmar que todos los subdominios bajo
el nombre elegido admiten HTTPS. No se activa la precarga pública.

La aplicación genera un nonce distinto por respuesta HTML para sus scripts y una
CSP con `frame-ancestors 'none'`. El proxy conserva esa CSP; para errores o recursos
sin política del servidor aplica una política restrictiva. Los objetos Storage se
entregan con `Content-Disposition: attachment` y `CSP: sandbox; default-src 'none'`,
incluidos archivos históricos. Una extensión permitida en el navegador no reemplaza
la validación de contenido del servidor.

Las cookies de sesión de producción son `Secure`, `HttpOnly` y `SameSite=Strict`,
sin `Domain` y limitadas a la aplicación. El proxy refuerza estas banderas. La política
CORS admite exactamente `APP_ORIGIN`, nunca `*`, `null`, subdominios ni el origen
aportado por cabeceras reenviadas. Rechaza un `Origin` ajeno antes de llegar a la
aplicación; las peticiones sin Origin siguen requiriendo red permitida y autorización.
La protección CSRF del servidor es independiente de CORS.

El límite del proxy es 4 MiB para la aplicación, 1 MiB para REST, 11 MiB para cargas
Storage y 16 KiB para sesión. Storage limita además cada archivo a 10 MiB. Hay límites
de conexiones, frecuencia por IP y tiempos de lectura; `429` indica que debe esperarse
antes de reintentar. Todas las unidades Compose tienen límites de CPU, memoria y
procesos; el heap Node de aplicación se limita a 768 MiB dentro de su contenedor de
1 GiB. Ajustar capacidades tras medir carga, conservando límites finitos.

## Preparar una instalación nueva

Ejecutar desde una sesión root (`sudo -i`), en la raíz del repositorio.
Los archivos privados se crean con permisos 0600; no ampliar permisos para ejecutar Compose:

```bash
export FINESA_CONFIG_DIR=/etc/finesa-inventario
bash deploy/platform/finesa.sh build-tools
bash deploy/platform/finesa.sh init --origin https://inventario.DOMINIO-CORPORATIVO
```

Completar app.env siguiendo deploy/platform/configuration.example. Instalar certificados
en las rutas indicadas y revisar supabase.env. El nombre mostrado es un marcador:
reemplazarlo por el DNS aprobado. init no sobrescribe instalaciones existentes.

Si el proxy corporativo de salida requiere una CA durante la construcción, suministrar
su PEM sin deshabilitar TLS:

```bash
export CORPORATE_CA_FILE=/ruta/ca-corporativa.pem
bash deploy/platform/finesa.sh build-tools --secret id=corporate_ca,src="$CORPORATE_CA_FILE"
```

Luego:

```bash
bash deploy/platform/finesa.sh preflight
bash deploy/platform/finesa.sh build
bash deploy/platform/finesa.sh up
bash deploy/platform/finesa.sh status
```

La base nueva no crea cuentas automáticamente. Para una migración se conservan las
identidades, vínculos AD y ecosistema del respaldo. Con respaldo verificado y las migraciones
compatibles aplicadas, TI ejecuta el [bootstrap protegido de USRINVTI](jerarquia-usuarios.md#activación-inicial-por-ti)
solo sobre su identidad preexistente y verificada. Después, USRINVTI crea los administradores
operativos desde la aplicación; no se asignan roles según grupos o correos enviados por el navegador.
Una instalación vacía requiere preparar esa identidad por un procedimiento administrativo
privado antes del bootstrap. No crear una cuenta admin con contraseña local.
preflight comprueba configuración; no afirma que AD o Microsoft acepten las credenciales.
La prueba real de ingreso, consulta LDAPS y SMTP desde el servidor sigue siendo obligatoria.

Comprobar desde el contenedor con un usuario AD designado (sin pedir su contraseña):

```bash
bash deploy/platform/finesa.sh compose exec app node .output/connectivity.mjs ldaps USUARIO
bash deploy/platform/finesa.sh compose exec app node .output/connectivity.mjs smtp
```

La segunda comprobación autentica el buzón y valida STARTTLS sin enviar correos.
La prueba de acta se realiza después desde la aplicación con un destinatario designado.

## Migrar desde el equipo actual

1. Construir la imagen de herramientas en el equipo origen:

```powershell
docker build --target tools -t finesa-tools:fc79fc6-docker .
```

2. Acordar ventana de mantenimiento, detener el servidor de la aplicación en 8080 y
   mantener PostgreSQL iniciado. Exportar hacia una carpeta nueva, privada y fuera de OneDrive:

```powershell
node scripts/export-platform.mjs C:\RespaldosPrivados\finesa-corte
```

El exportador comprueba que 8080 esté detenido, verifica la instalación local, detiene
los otros servicios, registra recuentos/huellas de tablas, detiene PostgreSQL y respalda
db-data, db-config y storage-data. Incluye solamente la configuración necesaria.
La instalación permanece detenida. En Windows, aplicar ACL al destino para restringirlo
al operador, SYSTEM y administradores antes de transferirlo.

3. Transferir el respaldo por canal seguro al servidor. Incluye secretos y datos personales.
   Verificar que la imagen PostgreSQL tenga exactamente el ID registrado en manifest.json.
   Si el tag descargado cambió, trasladar la imagen original por docker save/load; no forzar
   la restauración con otra versión. Este procedimiento físico exige Linux amd64.

4. Importar configuración a una carpeta nueva. Se conservan las claves del origen:

```bash
export FINESA_CONFIG_DIR=/etc/finesa-inventario
bash deploy/platform/finesa.sh build-tools
bash deploy/platform/finesa.sh import-config /srv/respaldos/finesa-corte --origin https://inventario.DOMINIO-CORPORATIVO
```

5. Completar LDAPS, certificados, SMTP y revisar redes. Construir y restaurar:

```bash
bash deploy/platform/finesa.sh preflight
bash deploy/platform/finesa.sh build
# Fijar en supabase.env POSTGRES_IMAGE al postgresImageId del manifest.json.
# La imagen exacta debe estar disponible mediante docker load antes de continuar.
bash deploy/platform/finesa.sh restore /srv/respaldos/finesa-corte
```

restore comprueba SHA-256 de los archivos, imagen/arquitectura y que los tres volúmenes
estén vacíos antes de extraer. Rechaza respaldos con enlaces/archivos especiales.
No crear ni arrancar contenedores antes de restore: Docker puede inicializar db-config
desde la imagen. El procedimiento reserva los volúmenes vacíos antes de crear contenedores.
Si una extracción se interrumpe, los volúmenes parciales no se reutilizan: restaurar
en un proyecto y volúmenes nuevos, conservando los parciales para diagnóstico.

6. Antes de habilitar usuarios, iniciar únicamente PostgreSQL y comparar inventario:

```bash
bash deploy/platform/finesa.sh compose up -d --wait db
bash deploy/platform/finesa.sh inventory /srv/verificacion-finesa
diff /srv/respaldos/finesa-corte/records.json /srv/verificacion-finesa/records.json
```

La comparación debe ser idéntica antes de iniciar servicios que puedan actualizar datos.
Verificar también que las firmas y PDF del volumen restaurado correspondan a las actas.
Después de comprobar integridad, detener PostgreSQL y conservar ese respaldo. Vaciar
`POSTGRES_IMAGE` en supabase.env para seleccionar `finesa-postgres:$RELEASE_TAG`, la capa
17.12 endurecida construida para esta entrega. Iniciar solamente db, comprobar salud,
la versión `SELECT version()`, las extensiones instaladas y repetir la comparación
del inventario. Validar el descifrado de información Vault y documentos si se usan.
No ejecutar `ALTER EXTENSION` ni escrituras de negocio durante esta fase. Si hay
una diferencia o falla la compatibilidad, detener y restaurar el respaldo en
volúmenes nuevos con su imagen original; no improvisar una bajada de versión sobre
datos que ya recibieron escrituras. `up` rechaza la imagen de restauración y la
capa de seguridad anterior basada en 17.6;
la comprobación de restauración sigue exigiendo el **ID exacto** del manifiesto y no
se admite una excepción para imágenes "parecidas".

Luego ejecutar up y las pruebas funcionales. La migración no reenvía correos ni altera
los PDF históricos. Los enlaces anteriores que apuntan al equipo local se reemplazan
mediante reenvío explícito desde el detalle del acta cuando sea necesario.

No habilitar escrituras simultáneas en origen y destino. Conservar el origen detenido
y el respaldo hasta que Plataforma acepte el cambio. Si ya hubo movimientos nuevos
en el destino, volver al origen sin trasladarlos perdería información: detener escrituras
y acordar recuperación desde el respaldo/destino vigente.

## Respaldo, actualización y recuperación

```bash
bash deploy/platform/finesa.sh backup /srv/respaldos/finesa-NUEVO
bash deploy/platform/finesa.sh up
```

backup detiene los servicios y los mantiene detenidos al finalizar. Produce archivos
comprimidos, configuración original, recuentos y manifiesto SHA-256. Copiarlos a un
destino externo cifrado y ensayar su restauración periódicamente. Un respaldo físico
no ofrece recuperación punto en el tiempo; Plataforma definirá frecuencia y retención
según su RPO/RTO. No usar docker compose down -v para detener el sistema.

Para actualizar, seguir el [procedimiento por commit de GitHub](actualizaciones-github.md):
construir la versión candidata, respaldar con la versión vigente y activar la nueva.
RELEASE_TAG identifica conjuntamente las imágenes de aplicación y herramientas.
El servicio de migraciones usa
un bloqueo PostgreSQL y verifica checksums. Una migración modificada detiene el despliegue.
Si una actualización modifica datos, la reversión exige recuperar el conjunto coherente
de imagen, volúmenes y secretos; cambiar solo el tag de la aplicación no revierte SQL.

Comandos de operación:

```bash
bash deploy/platform/finesa.sh logs app
bash deploy/platform/finesa.sh status
bash deploy/platform/finesa.sh stop
bash deploy/platform/finesa.sh compose exec db psql -U postgres -d postgres
```

El comando antiguo `maintenance` informa que Studio y Meta no están habilitados;
no publica puertos ni arranca herramientas adicionales. El diagnóstico se realiza
desde el servidor autorizado mediante logs y psql. Monitorear espacio de volúmenes, respaldos, estado de
contenedores, /health/ready desde una red permitida, expiración TLS y fallos de AD/correo.
Los logs se rotan y Nginx no registra URLs ni tokens. /health/live comprueba el proceso;
/health/ready comprueba Auth, REST y Storage, sin revelar claves ni datos.

## Criterios de aceptación

- HTTPS válido, aplicación y APIs cliente disponibles desde las redes autorizadas.
- Rechazo desde otra red aunque se falsifiquen cabeceras de IP.
- Sin acceso externo a PostgreSQL, Studio, API administrativa Auth ni administración Realtime.
- Ingreso por el microservicio AD y búsqueda LDAPS de usuarios para el alta.
- USRINVTI abre Administradores y Auditoría, sin acceso operativo; crear/suspender/reactivar un administrador de prueba autorizado.
- El administrador tiene operación completa y gestiona auxiliares, pero no consulta auditoría ni administra otras cuentas admin. Verificar un auxiliar con permisos limitados.
- Lectura de empleados/equipos, actualización entre dos sesiones y acceso a archivos.
- Firma técnica original visible en acta/PDF; aceptación por correo sin duplicar movimientos.
- Envío a un destinatario corporativo designado, revisión del estado SMTP y aceptación desde la red.
- Reinicio sin pérdida de datos; restauración con recuentos/huellas idénticos.
- Pruebas documentadas con resultado y responsable. La conectividad real depende de Plataforma.

La prueba reproducible de contenedores se ejecuta con `sudo bash deploy/platform/test-compose.sh`.
Solo usa datos sintéticos, proyectos nuevos y puertos de prueba; elimina sus contenedores y
volúmenes al terminar. El respaldo sintético se conserva en una carpeta temporal privada.
Consultar también [el informe de validación de esta entrega](validacion-docker.md).

La observabilidad opcional de la aplicación se configura según
[la guía de SigNoz](observabilidad-signoz.md). Permanece desactivada en instalaciones
nuevas y utiliza conexiones salientes al colector; no publica servicios adicionales.
