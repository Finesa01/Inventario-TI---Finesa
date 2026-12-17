# Seguridad de los contenedores y del punto de entrada

Revisión inicial: 15 de diciembre de 2026. Actualización de imgproxy: 17 de diciembre
de 2026. Esta entrega debe aprobar las pruebas del SHA
candidato antes de habilitar usuarios. Un resultado de Trivy sin hallazgos no
demuestra ausencia de vulnerabilidades; sus resultados dependen de la base CVE y
de los componentes que puede identificar.

## Imágenes y compatibilidad

`Dockerfile` fija las imágenes Node 24 y Bun mediante digest. Nginx pasa a 1.30.9,
con su digest, y se actualizan los paquetes de su distribución. La elección sigue
los [avisos de seguridad de Nginx](https://nginx.org/en/security_advisories.html).
Las etapas de ejecución y herramientas no incluyen npm, npx ni Corepack.

Los servicios se construyen como imágenes `finesa-*` con la misma `RELEASE_TAG`.
La referencia inicial de Auth 2.199.0, Realtime 2.177.1, Storage 1.98.7, Envoy 1.39.6
e imgproxy 4.0.25 corresponde a la configuración oficial de Supabase consultada en
el [commit 72936847bd8b7fe5a0b2693106354203206d9d65](https://github.com/supabase/supabase/blob/72936847bd8b7fe5a0b2693106354203206d9d65/docker/docker-compose.yml).
La imagen actual de imgproxy es **4.0.27**, publicada por su proveedor y fijada en
`services.Dockerfile` al digest de índice
`sha256:16085e1d720e75f90df61eb4beaadb02726f32204a827419d38ccdf4d79301c4`.
Su manifiesto Linux amd64 es
`sha256:8d71f0d4938bd8746361cedf0651376d5421686082336a167f4107da359be401`.
La [versión oficial](https://github.com/imgproxy/imgproxy/releases/tag/v4.0.27)
incluye correcciones y actualización de dependencias. El resultado del escaneo
del SHA final debe verificarse en CI; la matriz histórica de este documento no
acredita esta versión nueva.
`patch-os.sh` aplica las actualizaciones firmadas de la distribución sin desactivar
la validación TLS. Las compilaciones corporativas admiten una CA como secreto de
BuildKit. Un fallo de actualización detiene la construcción.

Auth se recompila desde el mismo commit de 2.199.0, con Go y bibliotecas
corregidas, conservando sus migraciones. Sus pruebas upstream de configuración
y criptografía pasan durante la construcción. Ver
[auth-container-hardening.md](auth-container-hardening.md).
Storage conserva el ejecutable, las migraciones y los módulos nativos originales;
instala un lock de producción con correcciones compatibles y verifica sus APIs.
El detalle está en [vendor/storage/README.md](../deploy/platform/vendor/storage/README.md).
Realtime elimina AWS CLI y Python, que no se utilizan en el despliegue de un
solo nodo. Las bibliotecas nativas de Erlang se conservan; el servicio se prueba
después de reconstruirlo.

PostgreSQL se actualiza de **17.6.1.136 a 17.12.0.006**, conservando la versión
mayor 17 y Linux amd64. Se utiliza la imagen oficial de Supabase fijada por digest,
sin recompilar ni sustituir por separado el motor o sus extensiones. La construcción
calcula los SHA-256 de todos los archivos de su `/nix/store` antes de actualizar
Alpine y exige que sigan idénticos después. Esa versión oficial ya usa `su-exec`
en lugar de un ejecutable gosu con Go obsoleto; se verifican UID, GID y versión.
Referencias: [release Supabase](https://github.com/supabase/postgres/releases/tag/17.12.0.006),
[avisos PostgreSQL 17](https://www.postgresql.org/support/security/17/),
[política de versiones menores](https://www.postgresql.org/support/versioning/).

Esta capa no autoriza restaurar sobre otra imagen. El manifiesto conserva el ID
exacto de la imagen fuente y la restauración lo verifica antes de escribir. Para
un respaldo anterior, primero se restaura con su imagen original, se comprueban
los registros y archivos, se detienen los servicios y después se activa la capa
17.12 endurecida. En la copia sintética se verificaron registros idénticos y
descifrado de un secreto Vault creado antes de actualizar; también pg_net,
pgcrypto, UUID y pg_stat_statements. No se ejecuta `ALTER EXTENSION` automático:
se mantienen las versiones SQL existentes. `finesa.sh up` rechaza la imagen
original y la capa anterior basada en 17.6. Ver el procedimiento completo en
[despliegue-plataforma.md](despliegue-plataforma.md).

Studio y Meta se retiran del Compose de producción. El comando `maintenance`
explica que esas herramientas no forman parte de la entrega validada. Los
diagnósticos se realizan desde el servidor mediante los logs y `psql`; no se
publica otro puerto.

## Controles del proxy

- TLS 1.2 y 1.3, cifrados ECDHE/AEAD; tickets y early data desactivados.
- HSTS de un año con `includeSubDomains`, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff` y `Referrer-Policy: no-referrer`, incluso en errores.
- Se conserva la CSP con nonce producida por SSR. Si el upstream no aporta CSP,
  se aplica una política restrictiva con `frame-ancestors 'none'`.
- CORS permite únicamente `APP_ORIGIN`, con coincidencia exacta. `null`, dominios
  parecidos y otros orígenes reciben 403. Se eliminan los encabezados CORS que
  pudieran aportar los servicios internos.
- Cookies con `Secure`, `HttpOnly` y `SameSite=Strict`; la aplicación utiliza una
  cookie cifrada y no entrega los tokens de Supabase al navegador.
- Rutas directas Auth, REST, Storage y Realtime bloqueadas. El navegador utiliza
  únicamente el BFF del mismo origen; el gateway queda privado.
- El gateway privado no concede CORS comodín y elimina `Referer` antes de
  reenviar solicitudes. Sus logs omiten rutas y consultas para no registrar
  enlaces personales. Storage tiene `TRACING_ENABLED=false` explícito.
- Respuestas de Storage mediante el BFF con `Content-Disposition: attachment` y
  CSP `sandbox`, también para enlaces firmados.
- Encabezados de IP reenviada reemplazados por Nginx. El servicio confía solamente
  en la dirección del proxy configurado. La lista de seis redes se aplica antes
  de responder documentos, APIs, preflight o rutas de firma.
- Límites de cuerpos: 16 KiB sesión, 1 MiB REST, 11 MiB Storage y 4 MiB general.
  Las validaciones de aplicación establecen límites adicionales por operación.
- Límites de conexión, frecuencia y tiempos de espera. La lectura de sesión no
  consume el cupo de intentos POST. SSE se transmite sin buffering y tiene límites
  adicionales por usuario en la aplicación.

Todos los contenedores tienen límites de memoria, CPU y procesos. Se establece
`no-new-privileges`; la aplicación tiene filesystem de solo lectura y usuario no
privilegiado. Los servicios que no necesitan capabilities las eliminan. Se
mantienen exclusivamente las capacidades que requiere inicializar PostgreSQL.

## Verificación reproducible

`node deploy/platform/test-proxy-security.mjs` crea un Nginx real, un certificado
sintético y un upstream de prueba. Verifica TLS permitido y obsoleto, encabezados,
CSP nonce, cookies, CORS, red autorizada y rechazada, IP falsificada, bloqueo de
APIs directas, descarga de adjuntos y límites de tamaño. No utiliza datos reales.

`deploy/platform/smoke.mjs` verifica después la aplicación compilada y sus scripts
de hidratación, además de `/api/session` sin credenciales, la salud y los controles
del proxy. `test-compose.sh` cubre migración repetida, reinicio, respaldo y rechazo
de una segunda restauración sobre volúmenes que ya contienen información.

Los informes Trivy se generan por imagen, junto con SBOM, en el job de seguridad.
Los HIGH/CRITICAL que tienen corrección disponible bloquean la entrega. Los
hallazgos sin corrección deben conservarse en el informe y evaluarse por
alcanzabilidad; no se utilizan exclusiones generales para ocultarlos.

## Matriz histórica e interpretación de los avisos residuales

Escaneo local del 14 y 15-12-2026, Trivy 0.77.0 con inventario completo de paquetes y
base de avisos de esa fecha. Las nueve imágenes `finesa-*` utilizan la etiqueta
de ensayo `security-hardening`; sus IDs exactos, JSON saneados y SBOM están en
`.cache/security-audit/final-images`. No se ha publicado esta etiqueta.
Esta matriz corresponde a aquellas imágenes, incluida imgproxy **4.0.25**; no
representa los resultados actuales de imgproxy 4.0.27 ni de un nuevo commit.

| Imagen           |     Paquetes identificados | Críticos | Altos | Medios | Bajos | Sin severidad |
| ---------------- | -------------------------: | -------: | ----: | -----: | ----: | ------------: |
| Aplicación       |                         99 |        1 |     8 |    101 |    97 |            14 |
| Herramientas     |                        114 |        1 |    68 |    133 |   126 |            14 |
| Nginx            |                         71 |        0 |     0 |      0 |     0 |             0 |
| PostgreSQL 17.12 |                        176 |        0 |     0 |      6 |     1 |             0 |
| Auth             |                        174 |        0 |     1 |      0 |     1 |             0 |
| Realtime         |                        132 |        0 |    57 |    125 |   178 |            28 |
| Storage          |                        940 |        0 |     0 |     21 |     0 |             0 |
| Envoy            |                        104 |        0 |     0 |     34 |    10 |             0 |
| imgproxy         |                        288 |        0 |     0 |     48 |     5 |             8 |
| PostgREST        | 0, cobertura no disponible |        0 |     0 |      0 |     0 |             0 |

En aquel escaneo no se identificaron HIGH/CRITICAL con versión corregida disponible.
La tabla conserva los avisos residuales de esa fecha; se interpretan a continuación.

Los resultados se cuentan por imagen y paquete; no representan el número de
vulnerabilidades explotables desde la aplicación. La evidencia conserva tanto
los avisos corregibles como los que el distribuidor todavía no ha corregido.
No se ha aplicado un archivo global de exclusiones.

- **Debian/zlib, CVE-2023-45853:** el aviso crítico del paquete fuente se refiere
  a `contrib/minizip`. Debian indica que ese componente no está incluido en los
  binarios de zlib de Bookworm. En la imagen de la aplicación se verificó que
  no existen paquetes, ejecutables ni bibliotecas minizip. Esta clasificación
  no se extiende a otros avisos de zlib.
  [Registro de Debian](https://security-tracker.debian.org/tracker/CVE-2023-45853).
- **Aplicación Debian:** no se incluyen `systemd-homed` ni el módulo Perl
  `Archive::Tar`, relacionados con CVE-2026-16742 y CVE-2026-9538. La revisión
  del código no encontró llamadas al flujo de descompresión LZW/LZH de gzip
  (CVE-2026-41992), a las funciones ACL afectadas ni a las APIs ncurses
  señaladas. La aplicación ejecuta con UID 1000 y filesystem de solo lectura.
  Se mantienen los avisos de esos paquetes y debe repetirse el análisis si
  cambian sus usos. Referencias:
  [systemd](https://security-tracker.debian.org/tracker/CVE-2026-16742),
  [Archive::Tar](https://security-tracker.debian.org/tracker/CVE-2026-9538),
  [gzip](https://security-tracker.debian.org/tracker/CVE-2026-41992),
  [libacl](https://security-tracker.debian.org/tracker/CVE-2026-54369).
- **Auth/pgproto3:** queda un aviso alto sin versión corregida del proveedor,
  que requiere un servidor PostgreSQL malicioso. Auth solo conecta al servicio
  privado configurado; no acepta un servidor aportado por el navegador.
  Esto reduce la exposición, pero no sustituye la corrección upstream.
- **Herramientas y Realtime:** permanecen avisos del sistema operativo sin
  versión corregida según la distribución. Las herramientas no publican
  puertos y solo se ejecutan para operaciones internas. Realtime está detrás
  del BFF y no acepta acceso directo desde el navegador. Sus paquetes y avisos
  se mantienen en los SBOM para seguimiento de versiones.
- **PostgreSQL:** los siete avisos detectados restantes corresponden a jquery-ui
  dentro de documentación de Nix y a dependencias enumeradas en un Cargo.lock
  de código fuente incluido en la imagen. Esa documentación no se publica por
  HTTP. Un manifiesto de fuente no acredita por sí solo qué código está enlazado
  en cada extensión; se conserva la evidencia y la revisión de proveedores.
- **Cobertura del escáner:** Trivy no acredita las bibliotecas Haskell del
  binario PostgREST ni todos los binarios, extensiones y dependencias de Nix
  de PostgreSQL. Tampoco su ausencia de avisos sustituye revisar las versiones
  Erlang/Elixir de Realtime. Deben contrastarse con los avisos de cada proveedor.

El gate verde indica únicamente que el inventario esperado está completo y que
no quedan HIGH/CRITICAL con versión corregida identificada por Trivy. No equivale
a autorizar producción ni a declarar todas las dependencias libres de defectos.

Plataforma confirmó HTTP para el microservicio AD interno. La aplicación exige
activación explícita y una de las dos IP, puertos y ruta aprobados; el firewall
debe impedir otros destinos. AES no autentica la respuesta HTTP, por lo que
permanece el riesgo de intermediario hasta que el proveedor incorpore TLS.
El navegador sigue usando HTTPS y LDAPS exige su CA corporativa y validación
del certificado. Esta revisión no probó credenciales AD ni correo reales.
