import { probeTelemetry, probeDatabaseTelemetry, probeQueryTelemetry } from "./telemetry.mjs";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
try {
  if (process.argv.includes("--database") || process.argv.includes("--queries")) {
    // docker compose exec does not inherit secrets loaded by the running Node process.
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const values = parseEnv(
        readFileSync(process.env.APP_SECRETS_FILE || "/run/secrets/app.env", "utf8"),
      );
      process.env.SUPABASE_SERVICE_ROLE_KEY = values.SUPABASE_SERVICE_ROLE_KEY || "";
    }
    if (process.argv.includes("--queries")) {
      const result = await probeQueryTelemetry();
      console.log(
        `OTLP aceptó estadísticas y logs de ${result.queries} consultas SQL reales redactadas (${result.omitted} omitidas por validación). Busque db.postgresql.query.summary; son acumulados, no trazas de cada ejecución.`,
      );
    } else {
      const points = await probeDatabaseTelemetry();
      console.log(
        `OTLP aceptó métricas reales agregadas de PostgreSQL (${points} valores). Confirme db.postgresql.snapshot y finesa.postgresql.collection.success en SigNoz.`,
      );
    }
  } else {
    const accepted = await probeTelemetry();
    console.log(
      `OTLP aceptado por el receptor: ${accepted.join(", ")}. Confirme telemetry.delivery.check en SigNoz.`,
    );
  }
} catch {
  console.error(
    process.argv.includes("--database") || process.argv.includes("--queries")
      ? "No se confirmó la entrega de métricas PostgreSQL. Revise migración, configuración, conexión interna y acceso al colector."
      : "No se confirmó la entrega OTLP. Revise configuración, acceso al colector y sus pipelines; no se consultaron datos del inventario.",
  );
  process.exitCode = 1;
}
