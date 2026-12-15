# syntax=docker/dockerfile:1.7
# Keep the stable Auth source/migrations, rebuilding only its vulnerable Go dependencies.
FROM golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS build
ENV CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOTOOLCHAIN=local GOMAXPROCS=2 GOMEMLIMIT=768MiB
WORKDIR /src
RUN --mount=type=secret,id=corporate_ca,target=/run/secrets/corporate_ca \
    if [ -s /run/secrets/corporate_ca ]; then \
      cat /etc/ssl/certs/ca-certificates.crt /run/secrets/corporate_ca > /tmp/build-ca.pem; \
      export SSL_CERT_FILE=/tmp/build-ca.pem; \
    fi; \
    wget -O /tmp/auth.tar.gz https://codeload.github.com/supabase/auth/tar.gz/0725a1d90cd9fbbb2a26f3baf18afd400a436f66 \
    && echo '6a43d6ab4a5b2ee42f27aa0c86f23719b0f4c2d1a0a9e95327eb8dc0d617b442  /tmp/auth.tar.gz' | sha256sum -c - \
    && tar -xzf /tmp/auth.tar.gz --strip-components=1 \
    && rm /tmp/auth.tar.gz \
    && rm -f /tmp/build-ca.pem
RUN --mount=type=secret,id=corporate_ca,target=/run/secrets/corporate_ca \
    --mount=type=cache,target=/go/pkg/mod \
    if [ -s /run/secrets/corporate_ca ]; then \
      cat /etc/ssl/certs/ca-certificates.crt /run/secrets/corporate_ca > /tmp/build-ca.pem; \
      export SSL_CERT_FILE=/tmp/build-ca.pem; \
    fi; \
    go get github.com/go-jose/go-jose/v4@v4.1.6 github.com/go-chi/chi/v5@v5.4.0 \
      golang.org/x/net@v0.64.0 golang.org/x/crypto@v0.60.0 \
    && go mod download && go mod verify \
    && rm -f /tmp/build-ca.pem
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go test -mod=readonly -p 2 ./internal/crypto ./internal/conf \
    && go build -mod=readonly -p 2 -trimpath -buildvcs=false \
      -ldflags '-X github.com/supabase/auth/internal/utilities.Version=v2.199.0-finesa.1' \
      -o /out/auth . \
    && go version -m /out/auth

FROM supabase/gotrue:v2.199.0@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f AS auth
USER root
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    sh /tmp/patch-os.sh && rm /tmp/patch-os.sh
COPY --from=build /out/auth /usr/local/bin/auth
LABEL org.opencontainers.image.revision="0725a1d90cd9fbbb2a26f3baf18afd400a436f66" \
      org.finesa.auth.security-rebuild="1" \
      org.finesa.auth.known-advisory="CVE-2026-32286: upstream pgproto3/v2 has no patched release; see deployment documentation"
USER supabase
