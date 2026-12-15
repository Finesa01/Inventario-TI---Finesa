import { initializeTelemetry } from "../deploy/platform/telemetry.mjs";
try {
  initializeTelemetry();
} catch {
  console.warn(
    "[telemetria] No se pudo iniciar la observabilidad local; revise telemetry.env. La aplicación continúa.",
  );
}
