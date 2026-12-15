import { readFileSync } from "node:fs";
import { loadAppSecrets, validateBuild } from "./settings.mjs";
loadAppSecrets(process.env.APP_SECRETS_FILE || "/run/secrets/app.env");
validateBuild(JSON.parse(readFileSync(".output/build-config.json", "utf8")));
try {
  const { initializeTelemetry } = await import("../../.output/telemetry.mjs");
  initializeTelemetry();
} catch {
  console.warn(
    "[telemetria] No se pudo iniciar la observabilidad; revise la configuración OTEL. La aplicación continúa.",
  );
}
await import("../../.output/server/index.mjs");
