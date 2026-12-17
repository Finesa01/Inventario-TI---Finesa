# syntax=docker/dockerfile:1.7
# Supabase baseline reviewed on 2026-12-14; imgproxy includes a security patch update.
# Keep upstream entrypoints and restore each upstream runtime user after OS updates.
FROM supabase/realtime:v2.177.1@sha256:d7592d8b5dc9dff915ffe4494b32b55cd3e3453f8a60a36ca24e0a97d46b600d AS realtime
USER root
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt sh /tmp/patch-os.sh && rm /tmp/patch-os.sh
# This single-node on-premise deployment does not use AWS cluster certificates.
# Keep native runtime libraries; remove AWS CLI and its unused Python interpreter.
RUN DEBIAN_FRONTEND=noninteractive apt-get purge -y \
      awscli python3 python3-minimal python3.13 python3.13-minimal \
      libpython3-stdlib libpython3.13-stdlib libpython3.13-minimal \
    && test ! -e /usr/bin/aws && test ! -e /usr/bin/python3
USER nobody

FROM envoyproxy/envoy:v1.39.6@sha256:1fde8efee875e4e4f6a39a90fe49d9338e1caacce5762034ef9fb4bbb9ad6aed AS gateway
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt sh /tmp/patch-os.sh && rm /tmp/patch-os.sh

FROM ghcr.io/imgproxy/imgproxy:v4.0.27@sha256:16085e1d720e75f90df61eb4beaadb02726f32204a827419d38ccdf4d79301c4 AS imgproxy
USER root
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt sh /tmp/patch-os.sh && rm /tmp/patch-os.sh
USER 999

FROM supabase/postgres:17.12.0.006@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7 AS postgres
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
# PostgreSQL and its extensions live in Nix, outside Alpine's package database.
# Record and verify every Nix file from the official 17.12 release. A physical
# restore still uses the exact source image before this separately tested minor update.
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    mkdir -p /etc/finesa \
    && find /nix/store -type f -exec sha256sum '{}' + > /etc/finesa/postgres-nix.sha256 \
    && sh /tmp/patch-os.sh \
    && sha256sum -c /etc/finesa/postgres-nix.sha256 > /dev/null \
    && rm /tmp/patch-os.sh
# This official release already uses Alpine's maintained su-exec privilege drop.
RUN test ! -e /usr/local/bin/gosu \
    && ! grep -q 'gosu' /usr/local/bin/docker-entrypoint.sh \
    && test "$(su-exec postgres id -u)" = "$(id -u postgres)" \
    && test "$(su-exec postgres id -g)" = "$(id -g postgres)" \
    && postgres --version | grep -F ' 17.12' \
    && sha256sum -c /etc/finesa/postgres-nix.sha256 > /dev/null
LABEL org.finesa.postgres.security-layer="2" \
      org.finesa.postgres.base-image="supabase/postgres:17.12.0.006" \
      org.finesa.postgres.base-image-id="sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7"
