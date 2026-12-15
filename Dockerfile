# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS bun
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /app
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
# Optional enterprise CA comes from the build host, never from a disabled TLS check.
RUN --mount=type=secret,id=corporate_ca,target=/tmp/corporate-ca.pem \
    NODE_EXTRA_CA_CERTS=/tmp/corporate-ca.pem bun install --frozen-lockfile
COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ENV VITE_SUPABASE_URL=${VITE_SUPABASE_URL} \
    VITE_SUPABASE_PUBLISHABLE_KEY=${VITE_SUPABASE_PUBLISHABLE_KEY} \
    VITE_LOCAL_ONLY=true
RUN bun run build && node deploy/platform/build-manifest.mjs \
    && bun build --target=node --packages=bundle deploy/platform/connectivity.ts --outfile=.output/connectivity.mjs \
    && bun build --target=node --packages=bundle deploy/platform/telemetry.mjs --outfile=.output/telemetry.mjs

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS tools
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends postgresql-client ca-certificates openssl \
    && if [ -s /usr/local/share/ca-certificates/corporate.crt ]; then update-ca-certificates; fi \
    && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY deploy/platform /app/deploy/platform
COPY scripts/migration-checksum.mjs /app/scripts/migration-checksum.mjs
COPY supabase/migrations /app/supabase/migrations
ENTRYPOINT ["node", "/app/deploy/platform/manage.mjs"]

FROM nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce AS proxy
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    if [ -s /usr/local/share/ca-certificates/corporate.crt ]; then update-ca-certificates; fi; \
    apk upgrade --no-cache

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS app
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates \
    && if [ -s /usr/local/share/ca-certificates/corporate.crt ]; then update-ca-certificates; fi \
    && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 NITRO_HOST=0.0.0.0 NITRO_PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /app/.output ./.output
COPY --chown=node:node deploy/platform/telemetry-check.mjs ./.output/telemetry-check.mjs
COPY --chown=node:node deploy/platform/runtime.mjs deploy/platform/settings.mjs ./deploy/platform/
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "deploy/platform/runtime.mjs"]
