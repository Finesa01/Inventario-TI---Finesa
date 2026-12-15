import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  telemetryDefaults,
  validateTelemetryConfig,
} from "../deploy/platform/telemetry-config.mjs";

const active = {
  ...telemetryDefaults,
  OTEL_SDK_DISABLED: "false",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://10.160.11.16:4318",
  RELEASE_TAG: "release-test-123",
};
const root = fileURLToPath(new URL("../", import.meta.url));

test("telemetry stays disabled without a destination or with the explicit switch", () => {
  assert.equal(validateTelemetryConfig({}), null);
  assert.equal(validateTelemetryConfig(telemetryDefaults), null);
  assert.equal(validateTelemetryConfig({ ...active, OTEL_EXPORTER_OTLP_ENDPOINT: "" }), null);
  assert.equal(
    validateTelemetryConfig({
      ...active,
      OTEL_SDK_DISABLED: "true",
      OTEL_EXPORTER_OTLP_HEADERS_FILE: "/missing",
    }),
    null,
  );
});

test("approved collector produces independent signal settings and immutable release metadata", () => {
  assert.deepEqual(validateTelemetryConfig(active), {
    endpoint: "http://10.160.11.16:4318",
    serviceName: "app-inventario",
    environment: "production",
    serviceVersion: "release-test-123",
    timeoutMillis: 1000,
    headers: {},
    dbMetricsEnabled: false,
    dbQueriesEnabled: false,
    tracesEnabled: true,
    metricsEnabled: true,
    logsEnabled: true,
  });
  const configured = validateTelemetryConfig({
    ...active,
    OTEL_EXPORTER_OTLP_ENDPOINT: active.OTEL_EXPORTER_OTLP_ENDPOINT + "/",
    OTEL_LOGS_EXPORTER: "none",
    OTEL_METRICS_EXPORTER: "none",
    OTEL_SERVICE_VERSION: "candidate-456",
  });
  assert.equal(configured.endpoint, active.OTEL_EXPORTER_OTLP_ENDPOINT);
  assert.equal(configured.logsEnabled, false);
  assert.equal(configured.metricsEnabled, false);
  assert.equal(configured.tracesEnabled, true);
  assert.equal(configured.serviceVersion, "candidate-456");
  assert.equal(
    validateTelemetryConfig({
      ...active,
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://telemetry.finesa.test:4318",
    }).endpoint,
    "https://telemetry.finesa.test:4318",
  );
  const local = validateTelemetryConfig({
    ...active,
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://172.18.116.29:4318/",
    OTEL_DEPLOYMENT_ENVIRONMENT: "local",
  });
  assert.equal(local.endpoint, "http://172.18.116.29:4318");
  assert.equal(local.environment, "local");
});

test("configuration rejects alternate plain HTTP destinations and non-base collector URLs", () => {
  for (const endpoint of [
    "http://10.160.11.17:4318",
    "http://10.160.11.16:4317",
    "http://localhost:4318",
    "ftp://10.160.11.16:4318",
    "https://user:password@collector.test",
    "https://collector.test/v1/traces",
    "https://collector.test/?q=value",
    "https://collector.test/#value",
    "https://collector.test/?",
    "https://collector.test/#",
    " https://collector.test",
    "https://collector.test/../",
    "not a URL",
  ])
    assert.throws(() =>
      validateTelemetryConfig({ ...active, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint }),
    );
});

test("database metrics require an explicit boolean setting without requiring database secrets", () => {
  assert.equal(validateTelemetryConfig(active).dbQueriesEnabled, false);
  assert.equal(
    validateTelemetryConfig({ ...active, OTEL_DB_QUERIES_ENABLED: "true" }).dbQueriesEnabled,
    true,
  );
  assert.throws(
    () => validateTelemetryConfig({ ...active, OTEL_DB_QUERIES_ENABLED: "yes" }),
    /OTEL_DB_QUERIES_ENABLED/,
  );
  assert.equal(
    validateTelemetryConfig({ ...active, OTEL_DB_METRICS_ENABLED: undefined }).dbMetricsEnabled,
    false,
  );
  assert.equal(
    validateTelemetryConfig({ ...active, OTEL_DB_METRICS_ENABLED: "true" }).dbMetricsEnabled,
    true,
  );
  assert.equal(
    validateTelemetryConfig({ ...active, OTEL_DB_METRICS_ENABLED: "false" }).dbMetricsEnabled,
    false,
  );
  for (const value of ["", "yes", "1", "TRUE", true, false, 1])
    assert.throws(
      () => validateTelemetryConfig({ ...active, OTEL_DB_METRICS_ENABLED: value }),
      /OTEL_DB_METRICS_ENABLED/,
    );
});

test("protocol, exporters, propagators, timeout and metadata are validated before SDK creation", () => {
  const invalid = [
    ["OTEL_SDK_DISABLED", "yes"],
    ["OTEL_EXPORTER_OTLP_PROTOCOL", "grpc"],
    ["OTEL_TRACES_EXPORTER", "console"],
    ["OTEL_LOGS_EXPORTER", "otlp,console"],
    ["OTEL_METRICS_EXPORTER", "prometheus"],
    ["OTEL_PROPAGATORS", "b3"],
    ["OTEL_PROPAGATORS", "baggage,baggage"],
    ["OTEL_EXPORTER_OTLP_TIMEOUT", "99"],
    ["OTEL_EXPORTER_OTLP_TIMEOUT", "10001"],
    ["OTEL_EXPORTER_OTLP_TIMEOUT", "1.5"],
    ["OTEL_EXPORTER_OTLP_TIMEOUT", "NaN"],
    ["OTEL_SERVICE_NAME", "name\nvalue"],
    ["OTEL_DEPLOYMENT_ENVIRONMENT", "x".repeat(129)],
    ["OTEL_SERVICE_VERSION", "version with spaces"],
    ["OTEL_EXPORTER_OTLP_HEADERS", "authorization=private-value"],
    ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "https://other.test"],
    ["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "https://other.test"],
    ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "https://other.test"],
    ["OTEL_EXPORTER_OTLP_LOGS_HEADERS", "authorization=private-value"],
  ];
  for (const [key, value] of invalid)
    assert.throws(() => validateTelemetryConfig({ ...active, [key]: value }));
  for (const value of ["100", "10000"])
    assert.equal(
      validateTelemetryConfig({ ...active, OTEL_EXPORTER_OTLP_TIMEOUT: value }).timeoutMillis,
      Number(value),
    );
});

test("collector headers are loaded only from a bounded private JSON file without leaking its content", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "finesa-telemetry-"));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "headers.json");
  const env = {
    ...active,
    OTEL_EXPORTER_OTLP_HEADERS_FILE: "/run/config/otel-headers/headers.json",
  };
  const options = { headersRoot: dir };
  const secret = "synthetic-credential";
  writeFileSync(path, JSON.stringify({ authorization: "Bearer " + secret }), { mode: 0o600 });
  assert.deepEqual(validateTelemetryConfig(env, options).headers, {
    authorization: "Bearer " + secret,
  });
  for (const content of [
    "not-json-" + secret,
    "null",
    "[]",
    JSON.stringify({ authorization: 123 }),
    JSON.stringify({ authorization: "line\n" + secret }),
    JSON.stringify({ host: "collector.test" }),
    JSON.stringify({ authorization: secret, Authorization: secret }),
    JSON.stringify({ "bad name": secret }),
    JSON.stringify({ "content-type": "text/plain" }),
    JSON.stringify({ constructor: secret }),
    JSON.stringify({ a: "x".repeat(17000) }),
    JSON.stringify(
      Object.fromEntries(Array.from({ length: 17 }, (_, index) => ["x-key-" + index, "value"])),
    ),
  ]) {
    writeFileSync(path, content);
    assert.throws(
      () => validateTelemetryConfig(env, options),
      (error) => !error.message.includes(secret),
    );
  }
  for (const file of [
    "/tmp/headers.json",
    "/run/config/otel-headers/../headers.json",
    "/run/config/otel-headers/other/headers.json",
    "/run/config/otel-headers/headers.env",
    "/run/config/otel-headers/missing.json",
  ])
    assert.throws(() =>
      validateTelemetryConfig({ ...env, OTEL_EXPORTER_OTLP_HEADERS_FILE: file }, options),
    );
});

test("Compose keeps OTLP server-only, disabled by default and mounts credentials read-only", () => {
  const compose = JSON.parse(readFileSync(join(root, "deploy/platform/compose.json"), "utf8"));
  const app = compose.services.app;
  for (const [key, value] of Object.entries(telemetryDefaults))
    assert.equal(app.environment[key], `\${${key}:-${value}}`);
  assert.equal(app.environment.OTEL_SERVICE_VERSION, "${RELEASE_TAG:-fc79fc6-docker}");
  assert(app.volumes.includes("${FINESA_CONFIG_DIR:?}/telemetry:/run/config/otel-headers:ro"));
  assert(!Object.keys(app.build.args).some((key) => key.startsWith("OTEL_")));
  assert(!Object.hasOwn(app.environment, "OTEL_EXPORTER_OTLP_HEADERS"));
  for (const [name, service] of Object.entries(compose.services)) {
    if (name === "app") continue;
    assert(!Object.keys(service.environment || {}).some((key) => key.startsWith("OTEL_")));
    assert(
      !(service.volumes || []).some(
        (value) => typeof value === "string" && value.includes("otel-headers"),
      ),
    );
  }
});

test(
  "Linux init, import and offline preflight preserve telemetry without contacting a collector",
  {
    skip: process.env.RUN_TELEMETRY_DOCKER_TESTS !== "1",
    timeout: 60000,
  },
  () => {
    const script = String.raw`
    const { execFileSync } = require('node:child_process');
    const { readFileSync, writeFileSync, mkdirSync, statSync, chownSync } = require('node:fs');
    const { parseEnv } = require('node:util');
    const assert = require('node:assert/strict');
    const run = (dir, args) => execFileSync(process.execPath, ['/work/deploy/platform/manage.mjs', ...args], { env: { ...process.env, CONFIG_DIR: dir }, encoding: 'utf8' });
    run('/qa/new', ['init', '--origin', 'https://inventory.test']);
    const config = parseEnv(readFileSync('/qa/new/supabase.env', 'utf8'));
    assert.equal(config.OTEL_SDK_DISABLED, 'true');
    assert.equal(config.OTEL_DB_METRICS_ENABLED, 'false');
    assert.equal(config.OTEL_DB_QUERIES_ENABLED, 'false');
    assert.equal(config.OTEL_EXPORTER_OTLP_ENDPOINT, '');
    assert.equal(statSync('/qa/new/telemetry').mode & 0o777, 0o700);
    assert.equal(statSync('/qa/new/telemetry').uid, 1000);
    Object.assign(config, { OTEL_SDK_DISABLED: 'false', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://10.160.11.16:4318', OTEL_SERVICE_NAME: 'imported-service', OTEL_LOGS_EXPORTER: 'none', OTEL_DB_METRICS_ENABLED: 'true', OTEL_DB_QUERIES_ENABLED: 'true', OTEL_EXPORTER_OTLP_HEADERS_FILE: '/run/config/otel-headers/headers.json' });
    writeFileSync('/qa/new/supabase.env', Object.entries(config).map(([k,v]) => k + '=' + v).join('\n'));
    writeFileSync('/qa/new/telemetry/headers.json', JSON.stringify({ 'x-test-key': 'synthetic-credential' }), { mode: 0o600 });
    chownSync('/qa/new/telemetry/headers.json', 1000, 1000);
    run('/qa/imported', ['init', '--import', '/qa/new', '--origin', 'https://inventory.test']);
    const imported = parseEnv(readFileSync('/qa/imported/supabase.env', 'utf8'));
    for (const key of ['OTEL_SDK_DISABLED', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_SERVICE_NAME', 'OTEL_LOGS_EXPORTER', 'OTEL_DB_METRICS_ENABLED', 'OTEL_DB_QUERIES_ENABLED', 'OTEL_EXPORTER_OTLP_HEADERS_FILE']) assert.equal(imported[key], config[key]);
    assert.equal(statSync('/qa/imported/telemetry/headers.json').mode & 0o777, 0o600);
    assert.equal(statSync('/qa/imported/telemetry/headers.json').uid, 1000);
    assert.equal(readFileSync('/qa/imported/telemetry/headers.json', 'utf8'), readFileSync('/qa/new/telemetry/headers.json', 'utf8'));
    const app = parseEnv(readFileSync('/qa/imported/app.env', 'utf8'));
    Object.assign(app, { AD_ENABLED: 'true', AD_API_URL: 'http://10.238.56.132:8129/userinfo', AD_ALLOW_HTTP_FINESA: 'true', AD_AES_KEY: 'synthetic-key', AD_AES_IV: 'synthetic-vector', AD_LDAP_URL: 'ldaps://directory.finesa.test:636', AD_LDAP_BASE_DN: 'DC=finesa,DC=test', AD_LDAP_BIND_DN: 'synthetic-user', AD_LDAP_PASSWORD: 'synthetic-password', ACTAS_SMTP_PASSWORD: 'synthetic-password' });
    writeFileSync('/qa/imported/app.env', Object.entries(app).map(([k,v]) => k + '=' + v).join('\n'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=inventory.test', '-addext', 'subjectAltName=DNS:inventory.test', '-keyout', '/qa/imported/tls/privkey.pem', '-out', '/qa/imported/tls/fullchain.pem'], { stdio: 'pipe' });
    writeFileSync('/qa/imported/ad-ca.pem', readFileSync('/qa/imported/tls/fullchain.pem'));
    assert.match(run('/qa/imported', ['preflight']), /Telemetría configurada/);
    console.log('init/import/offline preflight: OK');
  `;
    const output = execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--tmpfs",
        "/qa:rw,mode=0700",
        "--mount",
        `type=bind,source=${resolve(root)},target=/work,readonly`,
        "--entrypoint",
        "node",
        process.env.TELEMETRY_TEST_IMAGE || "finesa-tools:security-hardening",
        "-e",
        script,
      ],
      { encoding: "utf8", timeout: 55000 },
    );
    assert.match(output, /init\/import\/offline preflight: OK/);
  },
);
