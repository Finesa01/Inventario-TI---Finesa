#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
QA="$(mktemp -d)"
SOURCE_PROJECT="finesa-platform-ci-$$"
TARGET_PROJECT="finesa-platform-restore-$$"
SOURCE="$QA/source"
TARGET="$QA/target"
TOOLS="finesa-tools:fc79fc6-docker"
export FINESA_CONFIG_DIR="$SOURCE"
finesa() { bash "$ROOT/deploy/platform/finesa.sh" "$@"; }
cleanup() {
  for config in "$SOURCE" "$TARGET"; do
    if [[ -f "$config/supabase.env" ]]; then
      FINESA_CONFIG_DIR="$config" bash "$ROOT/deploy/platform/finesa.sh" compose down --volumes --remove-orphans || true
    fi
  done
}
trap cleanup EXIT
finesa build-tools
docker run --rm --network none --entrypoint node -v "$ROOT:/work:ro" "$TOOLS" /work/deploy/platform/test-network-policy.mjs
finesa init --origin https://inventario.test:18443 --project "$SOURCE_PROJECT" --bind 127.0.0.1 --port 18443 --networks 172.29.248.10/32 --subnet 172.29.248.0/28
docker run --rm --entrypoint openssl -v "$SOURCE:/config" "$TOOLS" req -x509 -newkey rsa:2048 -nodes -keyout /config/tls/privkey.pem -out /config/tls/fullchain.pem -days 30 -subj /CN=inventario.test -addext subjectAltName=DNS:inventario.test >/dev/null 2>&1
finesa build
# QA has no real AD, SMTP credentials or corporate certificate, so it deliberately
# invokes Compose directly. Production up enforces preflight.
finesa compose up -d --wait --wait-timeout 300
for ip in 10 11; do
  extra=()
  [[ "$ip" == 11 ]] && extra=(--expect-denied)
  docker run --rm --network "${SOURCE_PROJECT}_edge" --ip "172.29.248.$ip" --entrypoint node -v "$SOURCE:/config:ro" "$TOOLS" /app/deploy/platform/smoke.mjs "${extra[@]}"
done
finesa compose exec -T db psql -X -U postgres -v ON_ERROR_STOP=1 < "$ROOT/deploy/platform/test-fixture.sql"
docker run --rm --network "${SOURCE_PROJECT}_backend" --entrypoint node -v "$SOURCE:/config:ro" "$TOOLS" /app/deploy/platform/test-storage.mjs
finesa compose run --rm --no-deps migrate migrate
finesa compose restart app
finesa compose up -d --wait --wait-timeout 120 app
finesa backup "$QA/backup"
export FINESA_CONFIG_DIR="$TARGET"
finesa import-config "$QA/backup" --origin https://inventario.test:18443 --project "$TARGET_PROJECT" --bind 127.0.0.1 --port 18444 --subnet 172.29.249.0/28 --backend-subnet 172.29.246.0/24 --proxy-ip 172.29.249.2 --gateway-ip 172.29.249.3 --app-ip 172.29.249.4
# The synthetic source already used the hardened image; restore exactly that ID.
export POSTGRES_IMAGE="$(docker image inspect --format '{{.Id}}' finesa-postgres:fc79fc6-docker)"
finesa restore "$QA/backup"
# A second restore must refuse non-empty volumes, even while services are stopped.
if finesa restore "$QA/backup"; then echo "ERROR: restauración destructiva permitida"; exit 1; fi
finesa compose up -d --wait db
finesa inventory "$QA/verified"
diff "$QA/backup/records.json" "$QA/verified/records.json"
finesa compose up -d --wait --wait-timeout 300 api-gw
docker run --rm --network "${TARGET_PROJECT}_backend" --entrypoint node -v "$TARGET:/config:ro" "$TOOLS" /app/deploy/platform/test-storage.mjs --verify
echo "PASS: arranque, HTTPS, redes, migración repetida, reinicio y restauración consistente."
echo "Respaldo sintético privado conservado en $QA"
