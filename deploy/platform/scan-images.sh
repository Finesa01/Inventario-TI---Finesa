#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SCANNER="${TRIVY_BIN:-trivy}"
TAG="${RELEASE_TAG:-fc79fc6-docker}"
[[ "$TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || exit 1
OUTPUT=".cache/security-ci/images"
mkdir -p "$OUTPUT"
# A rerun must never approve reports from a previous scan.
rm -f -- "$OUTPUT"/*.json "$OUTPUT"/*.image-id.txt
PRIVATE_REPORTS="$(mktemp -d)"
trap 'rm -rf -- "$PRIVATE_REPORTS"' EXIT
images=(inventario tools proxy postgres auth realtime storage gateway imgproxy)
refs=()
for image in "${images[@]}"; do refs+=("finesa-$image:$TAG"); done
refs+=("postgrest/postgrest:v14.18")
for ref in "${refs[@]}"; do
  name="${ref//\//_}"
  name="${name//:/_}"
  docker image inspect "$ref" --format '{{.Id}}' > "$OUTPUT/$name.image-id.txt"
  "$SCANNER" image --image-src docker --scanners vuln --ignorefile '' \
    --list-all-pkgs --format json --timeout 10m --output "$PRIVATE_REPORTS/$name.json" "$ref"
  node deploy/platform/security-gate.mjs --sanitize "$PRIVATE_REPORTS/$name.json" "$OUTPUT/$name.json"
  "$SCANNER" convert --format cyclonedx --output "$OUTPUT/$name.cdx.json" "$OUTPUT/$name.json"
done
# Full reports retain unfixed findings too; the automated gate is narrower.
RELEASE_TAG="$TAG" node deploy/platform/security-gate.mjs "$OUTPUT"
