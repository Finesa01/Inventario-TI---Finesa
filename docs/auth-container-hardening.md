# Reconstrucción de seguridad de Supabase Auth

La imagen estable `supabase/gotrue:v2.199.0` contiene dependencias Go con avisos de seguridad. Actualizar únicamente Alpine no sustituye esas dependencias dentro del binario. `deploy/platform/auth.Dockerfile` recompila el mismo código estable de Auth, sin cambiar sus migraciones ni la estructura de los datos.

## Fuentes y versiones

- Fuente: [Supabase Auth v2.199.0](https://github.com/supabase/auth/releases/tag/v2.199.0), commit `0725a1d90cd9fbbb2a26f3baf18afd400a436f66`. El archivo descargado se valida con SHA-256 antes de extraerlo.
- Compilador: Go 1.27.5, imagen oficial con digest fijado. Esta versión contiene [correcciones de seguridad de diciembre de 2026](https://go.dev/doc/devel/release#go1.27.5).
- Actualizaciones explícitas: `go-jose/v4 v4.1.6`, `chi/v5 v5.4.0`, `x/net v0.64.0` y `x/crypto v0.60.0`. `go mod verify` comprueba los módulos descargados; pruebas y compilación usan `-mod=readonly`.
- Runtime: la misma imagen oficial Auth 2.199.0 con actualización de paquetes de Alpine, el nuevo binario y usuario `supabase` sin privilegios. No contiene compilador ni código fuente de Go.

La versión del binario identifica la reconstrucción como `v2.199.0-finesa.1`. Conservar el digest de la imagen resultante junto al informe de escaneo y el registro de construcción de cada entrega. No reemplazar una imagen validada por otra construcción con el mismo nombre sin repetir la validación.

## Verificación

La construcción ejecuta las pruebas upstream de criptografía y configuración (`internal/crypto`, `internal/conf`) antes de compilar. El resultado debe someterse nuevamente a Trivy y a una prueba de Auth con una base de datos aislada: salud, creación de usuario de prueba, ingreso, renovación y cierre de sesión. Estas pruebas no deben utilizar usuarios, volúmenes ni credenciales de producción.

La validación del 14 de diciembre de 2026 completó esas pruebas sobre el entorno sintético restaurado. También comprobó que el cierre de sesión invalida la renovación y eliminó el usuario temporal al terminar. Se verificaron la versión del binario y su ejecución con el usuario `supabase`.

El escaneo completo de la imagen `sha256:6382a3aae5e1cd70b470b3fdb075de1a416a0df08525f3c6e1d9428158dcabc5` identificó 174 paquetes: **0 críticos, 1 alto y 1 bajo**, sin hallazgos medios ni desconocidos. La reconstrucción eliminó 15 hallazgos del binario anterior; los dos pendientes se describen abajo. Se generó además un SBOM CycloneDX con 176 componentes. Los artefactos de la ejecución quedan en `.cache/security-audit/auth-rebuilt.json`, `auth-rebuilt.cdx.json`, `auth-rebuilt.image-id.txt` y `auth-container-smoke-result.json`. El JSON de escaneo entregable está saneado para omitir la configuración interna de la imagen; el archivo privado original no debe publicarse.

Para construir desde la raíz del repositorio:

```sh
docker build --target auth -f deploy/platform/auth.Dockerfile \
  -t finesa-auth:security-rebuild .
```

Si el entorno de construcción usa inspección TLS corporativa, añadir `--secret id=corporate_ca,src=/ruta/ca-corporativa.pem`. Es una CA de confianza, no una clave privada; no se desactiva la validación TLS. Las capas de descarga y compilación no reciben claves del inventario ni contraseñas de base de datos.

## Vulnerabilidades sin versión corregida

**CVE-2026-32286 permanece pendiente en `github.com/jackc/pgproto3/v2 v2.3.3`.** El proveedor no publica una versión corregida de esa rama. Un servidor PostgreSQL malicioso puede causar una denegación de servicio al cliente; consultar [el aviso de Go](https://pkg.go.dev/vuln/GO-2026-4518) y [el seguimiento upstream](https://github.com/jackc/pgx/issues/2507). Auth estable todavía depende de esta rama mediante `pgconn`/`pgx/v4`; sustituirla por `pgx/v5` requiere una actualización compatible de Auth y sus dependencias, no un cambio de número de versión.

El escaneo conserva también **CVE-2026-41889**, de severidad baja, en `github.com/jackc/pgx/v4 v4.18.2`, igualmente sin versión corregida indicada para esta rama. Ambos avisos permanecen visibles en el informe y en la decisión de despliegue.

No se excluye el hallazgo del escáner ni se marca corregido. PostgreSQL debe permanecer privado, con credenciales protegidas y un destino fijo administrado por Plataforma. Este aislamiento limita la exposición, pero no corrige la biblioteca. La autorización de producción debe considerar expresamente este pendiente o esperar una versión upstream corregida. El informe de escaneo final conserva también cualquier otro aviso residual, sin listas de exclusión.
