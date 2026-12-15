import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readTelemetryConfig } from "./telemetry-config.mjs";

test("configuración local opcional, entorno local y valores limitados a telemetría", (t) => {
  const root = mkdtempSync(join(tmpdir(), "finesa-local-telemetry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(readTelemetryConfig(root), {});
  const file = join(root, "telemetry.env");
  writeFileSync(
    file,
    "OTEL_SDK_DISABLED=false\nOTEL_EXPORTER_OTLP_ENDPOINT=http://172.18.116.29:4318/\nOTEL_SERVICE_NAME=app-inventario\nOTEL_DB_METRICS_ENABLED=true\nOTEL_DB_QUERIES_ENABLED=true\n",
  );
  assert.equal(readTelemetryConfig(root).OTEL_DEPLOYMENT_ENVIRONMENT, "local");
  assert.equal(readTelemetryConfig(root).OTEL_DB_METRICS_ENABLED, "true");
  assert.equal(readTelemetryConfig(root).OTEL_DB_QUERIES_ENABLED, "true");
  writeFileSync(
    file,
    "OTEL_EXPORTER_OTLP_ENDPOINT=http://172.18.116.29:4318/\nOTEL_DB_METRICS_ENABLED=yes\n",
  );
  assert.throws(() => readTelemetryConfig(root), /OTEL_DB_METRICS_ENABLED/);
  writeFileSync(file, "SUPABASE_SERVICE_ROLE_KEY=test\n");
  assert.throws(() => readTelemetryConfig(root), /solo admite/);
  writeFileSync(file, "OTEL_EXPORTER_OTLP_ENDPOINT=http://unconfigured.test:4318\n");
  assert.throws(() => readTelemetryConfig(root), /Destino OTLP/);
});
