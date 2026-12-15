import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import {
  telemetryDefaults,
  validateTelemetryConfig,
} from "../deploy/platform/telemetry-config.mjs";

export function readTelemetryConfig(runtime) {
  const path = join(runtime, "telemetry.env");
  if (!existsSync(path)) return {};
  const config = parseEnv(readFileSync(path, "utf8"));
  const allowed = new Set([...Object.keys(telemetryDefaults), "OTEL_SERVICE_VERSION"]);
  for (const key of Object.keys(config)) {
    if (!allowed.has(key))
      throw new Error("telemetry.env solo admite las variables OTEL documentadas.");
  }
  // Do not accidentally classify a local workstation as a production deployment.
  config.OTEL_DEPLOYMENT_ENVIRONMENT ||= "local";
  validateTelemetryConfig(config);
  return config;
}
