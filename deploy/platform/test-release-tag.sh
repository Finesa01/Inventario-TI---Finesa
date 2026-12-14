#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$(id -u)" == 0 ]] || { echo "Ejecute esta prueba como root." >&2; exit 1; }
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
bash -n "$ROOT/deploy/platform/finesa.sh"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/finesa-release-tags.XXXXXX")"
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/config" "$WORK/repo/deploy/platform"
cp "$ROOT/deploy/platform/finesa.sh" "$WORK/repo/deploy/platform/finesa.sh"
export FINESA_CONFIG_DIR="$WORK/config" MOCK_DOCKER_LOG="$WORK/docker.log"
export PATH="$WORK/bin:$PATH"
SCRIPT="$WORK/repo/deploy/platform/finesa.sh"
cat > "$WORK/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
{
  printf 'command=%s release=%s\n' "${1:-}" "${RELEASE_TAG-}"
  printf 'arg=%s\n' "$@"
} >> "$MOCK_DOCKER_LOG"
if [[ "${1:-}" == run ]]; then
  # project_name invokes Node in the tools image; no container is created here.
  printf '%s\n' finesa-release-test
fi
MOCK
chmod +x "$WORK/bin/docker"
unset RELEASE_TAG CORPORATE_CA_FILE
cases=0

expect_ok() {
  local expected="$1"
  : > "$MOCK_DOCKER_LOG"
  bash "$SCRIPT" build-tools > "$WORK/output" 2>&1
  grep -Fxq -- "arg=finesa-tools:$expected" "$MOCK_DOCKER_LOG"
  grep -Fxq -- "command=build release=$expected" "$MOCK_DOCKER_LOG"
  : > "$MOCK_DOCKER_LOG"
  bash "$SCRIPT" compose config --services > "$WORK/output" 2>&1
  grep -Fxq -- "arg=finesa-tools:$expected" "$MOCK_DOCKER_LOG"
  grep -Fxq -- "command=run release=$expected" "$MOCK_DOCKER_LOG"
  grep -Fxq -- "command=compose release=$expected" "$MOCK_DOCKER_LOG"
  cases=$((cases + 1))
}

expect_bad() {
  local action
  for action in build-tools compose; do
    : > "$MOCK_DOCKER_LOG"
    if bash "$SCRIPT" "$action" > "$WORK/output" 2>&1; then
      echo "Se aceptó una etiqueta inválida ($action)." >&2
      exit 1
    fi
    grep -q '^RELEASE_TAG' "$WORK/output"
    test ! -s "$MOCK_DOCKER_LOG"
    test ! -e "$WORK/injected"
  done
  cases=$((cases + 1))
}

# Bootstrap without a config, and a config without any release entry.
expect_ok fc79fc6-docker
printf 'POSTGRES_PASSWORD=$(touch %s)\n' "$WORK/injected" > "$FINESA_CONFIG_DIR/supabase.env"
expect_ok fc79fc6-docker
test ! -e "$WORK/injected"

printf "RELEASE_TAG='abc-123'\r\n" > "$FINESA_CONFIG_DIR/supabase.env"
expect_ok abc-123
printf ' RELEASE_TAG = "Def_456" \r\n' > "$FINESA_CONFIG_DIR/supabase.env"
expect_ok Def_456
printf 'export RELEASE_TAG=git-789 # release comment\n' > "$FINESA_CONFIG_DIR/supabase.env"
expect_ok git-789
printf 'RELEASE_TAG="final-no-newline"' > "$FINESA_CONFIG_DIR/supabase.env"
expect_ok final-no-newline

printf 'RELEASE_TAG=first\nRELEASE_TAG=second\n' > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
# An explicit environment value takes precedence, without reading the file.
RELEASE_TAG=override expect_ok override
printf "RELEASE_TAG='unterminated\n" > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG missing-equals\n' > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG=\n' > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG=$(touch %s)\n' "$WORK/injected" > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG="$(touch %s)"\n' "$WORK/injected" > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG=`touch %s`\n' "$WORK/injected" > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad
printf 'RELEASE_TAG=valid;touch %s\n' "$WORK/injected" > "$FINESA_CONFIG_DIR/supabase.env"
expect_bad

printf 'RELEASE_TAG=valid\n' > "$FINESA_CONFIG_DIR/supabase.env"
RELEASE_TAG='' expect_bad
RELEASE_TAG='invalid/slash' expect_bad
RELEASE_TAG='.invalid-prefix' expect_bad
RELEASE_TAG="$(printf 'a%.0s' {1..128})" expect_ok "$(printf 'a%.0s' {1..128})"
RELEASE_TAG="$(printf 'a%.0s' {1..129})" expect_bad
printf 'Resolución de RELEASE_TAG: %s casos aprobados; Docker simulado, sin contenedores ni secretos reales.\n' "$cases"
