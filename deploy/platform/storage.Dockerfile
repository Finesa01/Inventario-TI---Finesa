# syntax=docker/dockerfile:1.7
FROM supabase/storage-api:v1.98.7@sha256:4d72e2a446855a8c5e9c91b5772b39a28e9f492ef032bb30f2bb9e9749efca6f AS upstream

FROM upstream AS storage
WORKDIR /app
# Preserve upstream application code, migrations, Node ABI and entrypoint. Only
# install the reviewed production lock; lifecycle scripts never execute here.
COPY deploy/platform/vendor/storage/package.json deploy/platform/vendor/storage/package-lock.json ./
RUN --mount=type=secret,id=corporate_ca,target=/run/secrets/corporate_ca \
    --mount=type=cache,target=/root/.npm \
    if [ -s /run/secrets/corporate_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/corporate_ca; fi; \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm ls --omit=dev --all > /dev/null
# fs-xattr is the only native addon normally compiled by npm install. Reuse the
# exact upstream binary (same image, Node version, architecture and package).
COPY --from=upstream /app/node_modules/fs-xattr/build/Release/xattr.node /app/node_modules/fs-xattr/build/Release/xattr.node
COPY deploy/platform/patch-os.sh /tmp/patch-os.sh
RUN --mount=type=secret,id=corporate_ca,target=/usr/local/share/ca-certificates/corporate.crt \
    sh /tmp/patch-os.sh && rm /tmp/patch-os.sh \
    && rm -rf /usr/local/lib/node_modules /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY deploy/platform/storage-dependencies.test.mjs /tmp/storage-dependencies.test.mjs
RUN node /tmp/storage-dependencies.test.mjs && rm /tmp/storage-dependencies.test.mjs
LABEL org.finesa.storage.base-image="supabase/storage-api:v1.98.7" \
      org.finesa.storage.dependencies-patched="2026-12-14"
