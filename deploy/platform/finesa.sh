#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$(id -u)" == 0 ]] || { echo "Ejecute desde una sesión root (sudo -i); los secretos se mantienen con permisos 0600." >&2; exit 1; }
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG="${FINESA_CONFIG_DIR:?Defina FINESA_CONFIG_DIR fuera del repositorio}"
[[ "$CONFIG" = /* ]] || { echo "FINESA_CONFIG_DIR debe ser absoluto." >&2; exit 1; }
export FINESA_CONFIG_DIR="$CONFIG"
# Limit concurrent image work on the initial 4 CPU / 8 GiB deployment host.
export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-2}"
# Do not source the private env file: its values are data, never shell commands.
# An explicit environment override lets a candidate release build without changing
# the configuration or image used by the currently running installation.
if [[ ! ${RELEASE_TAG+x} ]]; then
  RELEASE_TAG="fc79fc6-docker"
  if [[ -f "$CONFIG/supabase.env" ]]; then
    release_count=0
    release_key='^[[:blank:]]*(export[[:blank:]]+)?RELEASE_TAG([[:blank:]]|=|$)'
    release_assignment='^[[:blank:]]*(export[[:blank:]]+)?RELEASE_TAG[[:blank:]]*=[[:blank:]]*(.*)$'
    release_single="^'([^']*)'[[:blank:]]*(#.*)?$"
    release_double='^"([^"]*)"[[:blank:]]*(#.*)?$'
    release_unquoted='^([^[:blank:]#]+)[[:blank:]]*(#.*)?$'
    while IFS= read -r release_line || [[ -n "$release_line" ]]; do
      release_line="${release_line%$'\r'}"
      [[ "$release_line" =~ $release_key ]] || continue
      release_count=$((release_count + 1))
      [[ "$release_count" == 1 && "$release_line" =~ $release_assignment ]] || {
        echo "RELEASE_TAG duplicado o mal formado en supabase.env." >&2; exit 1;
      }
      release_value="${BASH_REMATCH[2]}"
      if [[ "$release_value" =~ $release_single || "$release_value" =~ $release_double || "$release_value" =~ $release_unquoted ]]; then
        RELEASE_TAG="${BASH_REMATCH[1]}"
      else
        echo "RELEASE_TAG mal formado en supabase.env." >&2; exit 1;
      fi
    done < "$CONFIG/supabase.env"
  fi
fi
[[ "$RELEASE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || {
  echo "RELEASE_TAG no es una etiqueta Docker válida." >&2; exit 1;
}
export RELEASE_TAG
TOOLS="finesa-tools:$RELEASE_TAG"
action="${1:-help}"
shift || true
project_name() {
  local project
  project="$(docker run --rm --entrypoint node -v "$CONFIG:/config:ro" "$TOOLS" -e "console.log(require('node:util').parseEnv(require('node:fs').readFileSync('/config/supabase.env','utf8')).COMPOSE_PROJECT_NAME)")"
  [[ "$project" =~ ^[a-z0-9][a-z0-9_-]+$ ]] || { echo "Nombre de instalación inválido." >&2; return 1; }
  printf '%s' "$project"
}
compose() {
  local extra=() project
  project="$(project_name)"
  if [[ -n "${CORPORATE_CA_FILE:-}" ]]; then extra=(-f "$ROOT/deploy/platform/build-ca.compose.json"); fi
  docker compose --project-name "$project" --env-file "$CONFIG/supabase.env" -f "$ROOT/deploy/platform/compose.json" "${extra[@]}" "$@"
}
manage() { docker run --rm -v "$CONFIG:/config" "$TOOLS" "$@"; }
db_id() { compose ps -aq db; }
postgres_image() { compose config --images db; }
verify_postgres_security_layer() {
  local image marker
  image="$(postgres_image)"
  marker="$(docker image inspect --format '{{index .Config.Labels "org.finesa.postgres.security-layer"}}' "$image")"
  [[ "$marker" == 2 ]] || {
    echo "PostgreSQL requiere la imagen 17.12 endurecida de esta entrega. Valide el respaldo original y la actualización menor antes de habilitar usuarios." >&2; return 1;
  }
}
build_postgres() {
  local extra=()
  if [[ -n "${CORPORATE_CA_FILE:-}" ]]; then extra=(--secret "id=corporate_ca,src=$CORPORATE_CA_FILE"); fi
  for option in "$@"; do [[ "$option" != --no-cache ]] || extra+=(--no-cache); done
  docker build --pull --target postgres -t "finesa-postgres:$RELEASE_TAG" -f "$ROOT/deploy/platform/services.Dockerfile" "${extra[@]}" "$ROOT"
}
volume() {
  local service="$1" destination="$2" id
  id="$(compose ps -aq "$service")"
  docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$destination\"}}{{.Name}}{{end}}{{end}}" "$id"
}
case "$action" in
  build-tools)
    docker build --pull --target tools -t "$TOOLS" -f "$ROOT/Dockerfile" "$@" "$ROOT" ;;
  init)
    mkdir -p "$CONFIG"
    manage init "$@" ;;
  import-config)
    BACKUP="${1:?Indique respaldo absoluto}"
    shift
    [[ "$BACKUP" = /* ]] || exit 1
    mkdir -p "$CONFIG"
    docker run --rm -v "$CONFIG:/config" -v "$BACKUP:/backup:ro" "$TOOLS" init --import /backup/config "$@" ;;
  render|preflight) manage "$action" "$@" ;;
  build)
    manage render
    build_postgres "$@"
    compose build --pull "$@" ;;
  up)
    manage preflight
    verify_postgres_security_layer
    # Recreate the one-shot job on each release; it never reapplies matching migrations.
    compose up -d --wait --wait-timeout 300 db auth rest realtime storage imgproxy api-gw
    compose run --rm --no-deps migrate migrate
    compose up -d --wait --wait-timeout 300 ;;
  status) compose ps ;;
  stop) compose stop ;;
  logs) compose logs --tail 100 "$@" ;;
  maintenance)
    echo "Studio y Meta están excluidos de la entrega por seguridad. Use logs y psql desde el servidor; su reintroducción exige versiones y pruebas aprobadas." >&2
    exit 1 ;;
  inventory)
    BACKUP="${1:?Indique carpeta absoluta}"
    [[ "$BACKUP" = /* ]] || exit 1
    mkdir -p "$BACKUP"
    compose run --rm --no-deps -v "$BACKUP:/backup" migrate inventory ;;
  backup)
    BACKUP="${1:?Indique carpeta absoluta NUEVA para respaldo}"
    [[ "$BACKUP" = /* && ! -e "$BACKUP" ]] || { echo "Destino debe ser absoluto y no existir." >&2; exit 1; }
    mkdir -m 700 -p "$BACKUP"
    mapfile -t services < <(compose --profile '*' config --services)
    for service in "${services[@]}"; do [[ "$service" == db ]] || compose --profile '*' stop "$service"; done
    compose run --rm --no-deps -v "$BACKUP:/backup" migrate inventory
    compose stop db
    id="$(db_id)"
    [[ "$(docker inspect --format '{{.State.ExitCode}}' "$id")" == 0 ]] || { echo "PostgreSQL no se detuvo correctamente."; exit 1; }
    [[ -z "$(compose ps -q --status running)" ]] || { echo "Todavía hay servicios activos."; exit 1; }
    image="$(docker inspect --format '{{.Image}}' "$id")"
    docker run --rm --network none -e POSTGRES_IMAGE_ID="$image" \
      -v "$CONFIG:/config:ro" -v "$BACKUP:/backup" \
      -v "$(volume db /var/lib/postgresql/data):/source/db-data:ro" \
      -v "$(volume db /etc/postgresql-custom):/source/db-config:ro" \
      -v "$(volume storage /var/lib/storage):/source/storage-data:ro" \
      "$TOOLS" export-volumes ;;
  restore)
    BACKUP="${1:?Indique respaldo absoluto}"
    [[ "$BACKUP" = /* ]] || exit 1
    [[ -z "$(compose ps -q --status running)" ]] || { echo "Detenga todos los servicios antes de restaurar."; exit 1; }
    # Creating a db container first would prepopulate db-config from the image.
    # Reserve empty labelled volumes BEFORE any container is created.
    project="$(project_name)"
    source_image="$(postgres_image)"
    if ! docker image inspect "$source_image" >/dev/null 2>&1; then
      echo "Falta la imagen PostgreSQL exacta del respaldo. Trasládela con docker save/load y configure POSTGRES_IMAGE antes de restaurar." >&2; exit 1;
    fi
    image="$(docker image inspect --format '{{.Id}}' "$source_image")"
    for role in db-data db-config storage-data; do
      docker volume create --label "com.docker.compose.project=$project" --label "com.docker.compose.volume=$role" "${project}_$role" >/dev/null
    done
    docker run --rm --network none -e POSTGRES_IMAGE_ID="$image" \
      -v "$BACKUP:/backup:ro" \
      -v "${project}_db-data:/target/db-data" \
      -v "${project}_db-config:/target/db-config" \
      -v "${project}_storage-data:/target/storage-data" \
      "$TOOLS" restore-volumes ;;
  compose) compose "$@" ;;
  *) echo "Uso: bash deploy/platform/finesa.sh build-tools|init|import-config|render|preflight|build|up|status|stop|logs|backup|restore|inventory|maintenance|compose"; exit 1 ;;
esac
