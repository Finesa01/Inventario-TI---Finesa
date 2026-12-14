// Maintainer-only: bun scripts/vendor-platform.mjs [supabase checkout]
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
const source = resolve(process.argv[2] || "../supabase-runtime");
const revision = "bc27d2661edd09a5d0b8d76ce33da6d4071a756e";
if (
  execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== revision
)
  throw new Error("Revisión de Supabase no válida.");
const dir = "deploy/platform";
mkdirSync(dir + "/vendor", { recursive: true });
for (const part of ["db", "api/envoy"]) {
  const target = dir + "/vendor/" + part;
  mkdirSync(target, { recursive: true });
  // Copy only tracked upstream configuration, never generated data or secrets.
  const files = execFileSync("git", ["-C", source, "ls-files", "docker/volumes/" + part], {
    encoding: "utf8",
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  for (const file of files) {
    const suffix = file.slice(("docker/volumes/" + part + "/").length);
    if (suffix.includes("/") && part === "db") continue;
    cpSync(join(source, file), join(target, suffix));
  }
}
cpSync(join(source, "LICENSE"), dir + "/vendor/LICENSE.supabase");
const listener = dir + "/vendor/api/envoy/lds.template.yaml";
writeFileSync(
  listener,
  readFileSync(listener, "utf8").replace(
    /inline_string: "[^\n]+"/,
    'inline_string: "%DOWNSTREAM_REMOTE_ADDRESS_WITHOUT_PORT% %REQ(:METHOD)% %RESPONSE_CODE% %BYTES_SENT%\\n"',
  ),
);
cpSync(join(source, "docker/.env.example"), dir + "/vendor/supabase.env.example");
writeFileSync(
  dir + "/vendor/README.md",
  "# Supabase vendorizado\n\nRevisión " +
    revision +
    " (self-hosted/v0.8.3). Configuración oficial, sin datos ni secretos.\nRegenerar con bun scripts/vendor-platform.mjs.\n",
);
const upstream = Bun.YAML.parse(readFileSync(join(source, "docker/docker-compose.yml"), "utf8"));
const services = upstream.services;
delete services.functions;
delete services.supavisor;
for (const service of Object.values(services)) {
  delete service.container_name;
  delete service.ports;
  service.networks = { backend: {} };
  service.platform = "linux/amd64";
  service.logging = { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } };
  if (service.healthcheck) {
    service.healthcheck.start_period = "60s";
    service.healthcheck.start_interval = "2s";
  }
}
services.db.volumes = services.db.volumes.map((v) => {
  if (v.startsWith("./volumes/db/data:")) return "db-data:/var/lib/postgresql/data";
  if (v.startsWith("./volumes/db/"))
    return v.replace("./volumes/db/", "./vendor/db/").replace(/:[zZ]$/, ":ro");
  return v;
});
services.storage.volumes = ["storage-data:/var/lib/storage"];
services.imgproxy.volumes = ["storage-data:/var/lib/storage:ro"];
services.storage.environment.STORAGE_PUBLIC_URL = "${APP_ORIGIN}";
services.storage.environment.REQUEST_ALLOW_X_FORWARDED_PATH = "false";
services.realtime.networks.backend.aliases = ["realtime-dev.supabase-realtime"];
services.realtime.healthcheck.interval = "10s";
services["api-gw"].volumes = services["api-gw"].volumes.map((v) =>
  v.replace("./volumes/api/", "./vendor/api/"),
);
services["api-gw"].networks.edge = { ipv4_address: "${API_GATEWAY_IP:?}" };
services["api-gw"].depends_on = Object.fromEntries(
  ["auth", "rest", "storage", "realtime"].map((s) => [s, { condition: "service_healthy" }]),
);
services.studio.profiles = ["maintenance"];
services.meta.profiles = ["maintenance"];
delete services.studio.volumes;
services.studio.environment.OPENAI_API_KEY = "";
services.studio.depends_on = { meta: { condition: "service_started" } };
const tools = {
  image: "finesa-tools:${RELEASE_TAG:-fc79fc6-docker}",
  build: { context: "../..", dockerfile: "Dockerfile", target: "tools" },
  platform: "linux/amd64",
  networks: { backend: {} },
  volumes: ["${FINESA_CONFIG_DIR:?}/supabase.env:/run/secrets/supabase.env:ro"],
};
services.migrate = {
  ...tools,
  command: ["migrate"],
  restart: "no",
  depends_on: Object.fromEntries(
    ["auth", "storage", "rest"].map((s) => [s, { condition: "service_healthy" }]),
  ),
};
services.app = {
  image: "finesa-inventario:${RELEASE_TAG:-fc79fc6-docker}",
  build: {
    context: "../..",
    dockerfile: "Dockerfile",
    target: "app",
    args: {
      VITE_SUPABASE_URL: "${APP_ORIGIN:?}",
      VITE_SUPABASE_PUBLISHABLE_KEY: "${ANON_KEY:?}",
    },
  },
  platform: "linux/amd64",
  restart: "unless-stopped",
  init: true,
  read_only: true,
  tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"],
  cap_drop: ["ALL"],
  security_opt: ["no-new-privileges:true"],
  stop_grace_period: "90s",
  environment: {
    APP_ORIGIN: "${APP_ORIGIN:?}",
    PUBLIC_SIGNATURE_ORIGIN: "${APP_ORIGIN:?}",
    DEPLOYMENT_MODE: "platform",
    LOCAL_ONLY: "true",
    INTERNAL_NETWORK_CIDRS: "${INTERNAL_NETWORK_CIDRS:?}",
    TRUSTED_PROXY_IPS: "${PROXY_IP:?}",
    SUPABASE_URL: "http://api-gw:8000",
    SUPABASE_PUBLISHABLE_KEY: "${ANON_KEY:?}",
    AD_DIRECTORY_PROVIDER: "ldaps",
    AD_LDAP_CA_FILE: "/run/config/ad-ca.pem",
    NODE_EXTRA_CA_CERTS: "/run/config/ad-ca.pem",
  },
  volumes: [
    "${FINESA_CONFIG_DIR:?}/app.env:/run/secrets/app.env:ro",
    "${FINESA_CONFIG_DIR:?}/ad-ca.pem:/run/config/ad-ca.pem:ro",
  ],
  networks: { edge: { ipv4_address: "${APP_IP:?}" } },
  depends_on: { migrate: { condition: "service_completed_successfully" } },
};
services.proxy = {
  image: "nginx:1.28-alpine",
  restart: "unless-stopped",
  ports: ["${BIND_IP:-0.0.0.0}:${HTTPS_PORT:-443}:443"],
  volumes: [
    "${FINESA_CONFIG_DIR:?}/nginx.conf:/etc/nginx/nginx.conf:ro",
    "${FINESA_CONFIG_DIR:?}/allowed.geo:/etc/nginx/allowed.geo:ro",
    "${FINESA_CONFIG_DIR:?}/tls:/run/tls:ro",
  ],
  networks: { edge: { ipv4_address: "${PROXY_IP:?}" } },
  depends_on: { app: { condition: "service_healthy" } },
  healthcheck: {
    test: ["CMD", "wget", "-q", "--spider", "http://127.0.0.1:8081/live"],
    interval: "15s",
    timeout: "5s",
    retries: 3,
  },
};
services.maintenance = {
  image: "nginx:1.28-alpine",
  profiles: ["maintenance"],
  ports: ["127.0.0.1:${MAINTENANCE_PORT:-18000}:8000"],
  volumes: ["./maintenance.conf:/etc/nginx/conf.d/default.conf:ro"],
  networks: { backend: {} },
  depends_on: {
    studio: { condition: "service_healthy" },
    "api-gw": { condition: "service_healthy" },
  },
};
const compose = {
  name: "${COMPOSE_PROJECT_NAME:-finesa-inventario}",
  services,
  networks: {
    backend: { internal: true, ipam: { config: [{ subnet: "${BACKEND_SUBNET:?}" }] } },
    edge: { ipam: { config: [{ subnet: "${EDGE_SUBNET:?}" }] } },
  },
  volumes: { "db-data": {}, "db-config": {}, "storage-data": {} },
};
writeFileSync(dir + "/compose.json", JSON.stringify(compose, null, 2) + "\n");
