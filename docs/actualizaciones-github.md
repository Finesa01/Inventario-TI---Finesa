# Actualizaciones del inventario desde GitHub

El repositorio oficial es **[Finesa01/Inventario-TI---Finesa](https://github.com/Finesa01/Inventario-TI---Finesa)**.
Todo cambio de código que llegue al servidor debe existir en este repositorio. Plataforma
despliega un commit completo aprobado, conservando la configuración privada y los volúmenes.
No editar el código dentro del servidor ni copiar cambios sueltos sobre la aplicación.

## Flujo de entrega

1. Desarrollo crea una rama, sube sus cambios y abre un pull request hacia `main`.
2. GitHub Actions ejecuta las comprobaciones de la aplicación en Windows/Linux y la prueba
   Docker aislada. El resultado agregado se llama **Validación completa**.
3. El responsable revisa el pull request. Después de integrarlo, verificar que también pasó
   la ejecución del **commit final de main**; no basta el resultado de la rama previa.
4. Registrar el SHA completo de 40 caracteres, enlace de esa ejecución, responsable y ventana
   de cambio. Plataforma descarga y despliega ese SHA con respaldo previo.
5. Validar en la red corporativa y registrar la versión que quedó operativa.

La publicación de código no despliega automáticamente en producción. Esta primera entrega
usa ejecución controlada por Plataforma desde el servidor. No requiere que GitHub se conecte
al inventario ni que tenga claves AD, SMTP, PostgreSQL o acceso administrativo al host.

## Configuración que debe completar el propietario del repositorio

- Conceder acceso de escritura a Desarrollo y lectura a Plataforma.
- Proteger `main`: pull request, revisión de otra persona, comprobación obligatoria
  **Validación completa**, impedir force push y eliminación de la rama. Aplicar las reglas
  a administradores según la política corporativa.
- Habilitar GitHub Actions. El workflow es `.github/workflows/check.yml`; permite además
  ejecución manual para volver a comprobar una versión.
- Mantener credenciales, certificados privados, `.env`, datos y respaldos fuera de Git.

Estas reglas son requisitos que se configuran en GitHub: añadir el workflow no activa por sí
solo la protección de ramas. Ver [protección de ramas](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

Para un repositorio privado, utilizar una credencial de lectura administrada por Plataforma,
por ejemplo una deploy key exclusiva para este repositorio. No habilitar escritura para el
servidor, no incluir tokens en la URL ni desactivar la comprobación de la clave SSH del host.
Ver [credenciales de despliegue](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys).

## Primera descarga

El servidor necesita Git además de Docker y Compose. Los siguientes comandos se ejecutan
en una sesión root (`sudo -i`). Usar carpetas privadas, fuera de volúmenes de datos:

```bash
umask 077
mkdir -p /opt/finesa/releases
git clone https://github.com/Finesa01/Inventario-TI---Finesa.git /opt/finesa/source
cd /opt/finesa/source
git fetch origin main

# Sustituir por el SHA aprobado con Validación completa satisfactoria en GitHub.
SHA=REEMPLAZAR_POR_SHA_COMPLETO
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || exit 1
git merge-base --is-ancestor "$SHA" origin/main || exit 1
git worktree add --detach "/opt/finesa/releases/$SHA" "$SHA"
cd "/opt/finesa/releases/$SHA"
export FINESA_CONFIG_DIR=/etc/finesa-inventario
export RELEASE_TAG="git-$SHA"
```

Continuar con la [instalación o migración de datos](despliegue-plataforma.md).
Tras `init` o `import-config`, guardar `RELEASE_TAG='git-SHA_COMPLETO'` en
`$FINESA_CONFIG_DIR/supabase.env` (sustituir SHA_COMPLETO por la misma variable SHA).
Así, operaciones posteriores a una nueva sesión siguen usando la versión instalada.
El valor de entorno RELEASE_TAG, si se define, tiene prioridad sobre ese archivo.

En instalaciones que requieran CA corporativa para descargar dependencias, definir
CORPORATE_CA_FILE como se indica en la guía principal. No deshabilitar la validación TLS.

## Actualización de una instalación en funcionamiento

Aplicar por fases. Si un comando falla, detener el procedimiento y revisar el diagnóstico.
Los comandos siguientes no deben ejecutarse simultáneamente con respaldos, restauraciones
u otro despliegue. El bloqueo protege dos ejecuciones de este procedimiento en el mismo host.

### 1. Fijar versión y preparar el candidato sin detener el servicio

Abrir una única sesión root y conservarla durante todas las fases. CURRENT debe apuntar al
directorio de la versión que está funcionando, registrado en la entrega anterior:

```bash
set -euo pipefail
umask 077
export FINESA_CONFIG_DIR=/etc/finesa-inventario
CURRENT=/opt/finesa/releases/SHA_ACTUAL
NEXT_SHA=REEMPLAZAR_POR_SHA_COMPLETO
[[ "$NEXT_SHA" =~ ^[0-9a-f]{40}$ ]]
test -d "$CURRENT"
test -f "$FINESA_CONFIG_DIR/supabase.env"
exec 9>"$FINESA_CONFIG_DIR/deploy.lock"
flock -n 9

test -z "$(git -C "$CURRENT" status --porcelain)"
case "$(git -C "$CURRENT" remote get-url origin)" in
  https://github.com/Finesa01/Inventario-TI---Finesa.git|git@github.com:Finesa01/Inventario-TI---Finesa.git) ;;
  *) echo 'El origen no es el repositorio oficial'; exit 1 ;;
esac
git -C "$CURRENT" fetch origin main
git -C "$CURRENT" merge-base --is-ancestor "$NEXT_SHA" origin/main
OLD_SHA=$(git -C "$CURRENT" rev-parse HEAD)
unset RELEASE_TAG
APP_ID=$(bash "$CURRENT/deploy/platform/finesa.sh" compose ps -q app)
test -n "$APP_ID"
test "$(docker inspect --format '{{.Config.Image}}' "$APP_ID")" = "finesa-inventario:git-$OLD_SHA"
# Las recuperaciones requieren el procedimiento específico, no una actualización hacia atrás.
test "$NEXT_SHA" != "$OLD_SHA"
git -C "$CURRENT" merge-base --is-ancestor "$OLD_SHA" "$NEXT_SHA"
NEXT="/opt/finesa/releases/$NEXT_SHA"
test ! -e "$NEXT"
git -C "$CURRENT" worktree add --detach "$NEXT" "$NEXT_SHA"

CA_ARGS=()
if [[ -n "${CORPORATE_CA_FILE:-}" ]]; then
  CA_ARGS=(--secret "id=corporate_ca,src=$CORPORATE_CA_FILE")
fi
RELEASE_TAG="git-$NEXT_SHA" bash "$NEXT/deploy/platform/finesa.sh" build-tools "${CA_ARGS[@]}"
# Construcción pura: no ejecutar build/preflight/render sobre la configuración activa todavía.
RELEASE_TAG="git-$NEXT_SHA" bash "$NEXT/deploy/platform/finesa.sh" compose build app migrate
RELEASE_TAG="git-$NEXT_SHA" bash "$NEXT/deploy/platform/finesa.sh" compose pull db auth rest realtime storage imgproxy api-gw proxy
```

La configuración pública del destino se incorpora a la imagen durante esta construcción;
los secretos permanecen en el servidor. No usar imágenes de QA ni cambiar las claves
Supabase al actualizar. Antes de continuar, confirmar la ejecución satisfactoria de
**Validación completa** para NEXT_SHA en GitHub y la aprobación de la ventana de cambio.

### 2. Respaldar con la versión vigente

```bash
BACKUP="/srv/respaldos/finesa-$(date -u +%Y%m%dT%H%M%SZ)-$OLD_SHA"
# El archivo privado debe identificar la versión vigente; no heredar una etiqueta candidata.
unset RELEASE_TAG
bash "$CURRENT/deploy/platform/finesa.sh" backup "$BACKUP"
printf '%s\n' "$OLD_SHA" > "$BACKUP/source-commit.txt"
```

El respaldo detiene servicios y los deja detenidos. Contiene base, archivos, configuración
y claves originales. Copiarlo al almacenamiento externo aprobado. Conservar el directorio
y las imágenes de la versión anterior; no ejecutar `docker system prune` ni `down -v`.

### 3. Seleccionar la versión y aplicar migraciones

```bash
# supabase.env generado por init contiene una única línea RELEASE_TAG.
test "$(grep -c '^RELEASE_TAG=' "$FINESA_CONFIG_DIR/supabase.env")" = 1
sed -i "s/^RELEASE_TAG=.*/RELEASE_TAG='git-$NEXT_SHA'/" "$FINESA_CONFIG_DIR/supabase.env"
if ! bash "$NEXT/deploy/platform/finesa.sh" up; then
  bash "$NEXT/deploy/platform/finesa.sh" stop
  echo 'Actualización fallida: instalación detenida; revisar antes de recuperar.'
  exit 1
fi
bash "$NEXT/deploy/platform/finesa.sh" status
printf '%s\n' "$NEXT_SHA" > "$FINESA_CONFIG_DIR/deployed-commit.txt"
```

`up` genera la configuración del proxy, comprueba requisitos y salud, y ejecuta migraciones
con bloqueo PostgreSQL y checksum. La aplicación se inicia después. Para operaciones
posteriores, usar el directorio NEXT y la etiqueta persistida, no el directorio anterior.

Si falla esta fase, no marcar el commit como desplegado ni arrancar la aplicación antigua
contra una base posiblemente migrada. Mantener la entrada detenida con `stop`, guardar los
diagnósticos y decidir reparación hacia delante o recuperación del conjunto completo.

### 4. Verificación funcional

Desde una red permitida verificar HTTPS, ingreso AD, consulta de empleados, archivos,
firma técnica y PDF. Realizar una prueba de acta/correo con destinatario designado según
la ventana acordada. Registrar SHA, enlace de Actions, responsable, ruta del respaldo,
hora y resultados en el control de cambios de Plataforma. Liberar el bloqueo cerrando
la sesión. La aceptación técnica de Docker no sustituye estas pruebas corporativas.

## Recuperación

Conservar código, imágenes, respaldo y secretos como un conjunto. El SHA de origen queda
en source-commit.txt junto al manifiesto del respaldo. No usar `git reset --hard` en el
directorio activo ni borrar volúmenes existentes para volver a una versión anterior.

Seguir el [procedimiento de restauración](despliegue-plataforma.md): restaurar en volúmenes
vacíos con la versión e imagen PostgreSQL correspondientes, verificar recuentos y archivos,
y habilitar únicamente una instalación. Volver solo a la imagen anterior no deshace las
migraciones. Si hubo movimientos posteriores, resolver su conservación antes del cambio.

## Estado de esta preparación

El 14 de diciembre de 2026 se comprobó que el repositorio oficial estaba vacío. El remoto
local `origin` apunta a él; el anterior se conservó como `legacy-local`. Una comprobación
`git push --dry-run` fue rechazada con HTTP 403 para la cuenta Roddy0823; no publicó archivos.
El propietario debe conceder escritura a esa cuenta o conectar otra cuenta autorizada.
La publicación inicial, la ejecución de Actions en
ese repositorio y la protección de main deben completarse con una cuenta autorizada.
Este documento no acredita un despliegue ni modifica los servidores de Finesa.
