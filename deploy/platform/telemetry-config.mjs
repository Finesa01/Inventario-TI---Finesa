import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HEADERS_ROOT = "/run/config/otel-headers";
const HTTP_COLLECTORS = new Set(["http://10.160.11.16:4318", "http://172.18.116.29:4318"]);
const MAX_HEADERS_BYTES = 16384;

export const telemetryDefaults = Object.freeze({
  OTEL_SDK_DISABLED: "true",
  OTEL_EXPORTER_OTLP_ENDPOINT: "",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_METRICS_EXPORTER: "otlp",
  OTEL_LOGS_EXPORTER: "otlp",
  OTEL_DB_METRICS_ENABLED: "false",
  OTEL_DB_QUERIES_ENABLED: "false",
  OTEL_EXPORTER_OTLP_TIMEOUT: "1000",
  OTEL_PROPAGATORS: "baggage,tracecontext",
  OTEL_SERVICE_NAME: "app-inventario",
  OTEL_DEPLOYMENT_ENVIRONMENT: "production",
  OTEL_EXPORTER_OTLP_HEADERS_FILE: "",
});

function metadata(value, fallback, key) {
  const selected = value || fallback;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(selected))
    throw new Error(`${key} debe ser un identificador de hasta 128 caracteres.`);
  return selected;
}

function readHeaders(file, root) {
  if (!file) return {};
  const name = file.slice(HEADERS_ROOT.length + 1);
  if (!file.startsWith(HEADERS_ROOT + "/") || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.json$/.test(name))
    throw new Error(
      "OTEL_EXPORTER_OTLP_HEADERS_FILE debe ser un archivo JSON bajo /run/config/otel-headers.",
    );
  let source;
  try {
    const directory = lstatSync(root);
    const stat = lstatSync(join(root, name));
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > MAX_HEADERS_BYTES ||
      (process.platform !== "win32" && ((directory.mode | stat.mode) & 0o077) !== 0)
    )
      throw new Error("invalid file");
    source = readFileSync(join(root, name), "utf8");
  } catch {
    throw new Error(
      "No se puede leer el archivo privado de cabeceras OTLP; compruebe ruta, permisos 0700/0600 y tamaño máximo de 16 KiB.",
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error("El archivo de cabeceras OTLP debe contener un objeto JSON válido.");
  }
  if (
    !parsed ||
    Array.isArray(parsed) ||
    typeof parsed !== "object" ||
    Object.keys(parsed).length > 16
  )
    throw new Error("Las cabeceras OTLP deben ser un objeto con hasta 16 pares de texto.");
  const seen = new Set();
  const headers = {};
  for (const [key, value] of Object.entries(parsed)) {
    const normalized = key.toLowerCase();
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(key) ||
      [
        "__proto__",
        "prototype",
        "constructor",
        "host",
        "content-length",
        "content-type",
        "connection",
        "transfer-encoding",
        "cookie",
        "set-cookie",
      ].includes(normalized) ||
      seen.has(normalized) ||
      typeof value !== "string" ||
      !/^[\x20-\x7E]{1,4096}$/.test(value)
    )
      throw new Error(
        "Cabecera OTLP inválida: utilice nombres únicos y valores de texto sin controles ni cabeceras de transporte.",
      );
    seen.add(normalized);
    headers[key] = value;
  }
  return headers;
}

// headersRoot remaps only the private mount for offline preflight/tests. The
// configured filename must still use the same absolute path as the app container.
export function validateTelemetryConfig(env = process.env, { headersRoot = HEADERS_ROOT } = {}) {
  if (env.OTEL_SDK_DISABLED === "true" || !env.OTEL_EXPORTER_OTLP_ENDPOINT) return null;
  if (env.OTEL_SDK_DISABLED && env.OTEL_SDK_DISABLED !== "false")
    throw new Error("OTEL_SDK_DISABLED debe ser true o false.");
  const dbMetrics = env.OTEL_DB_METRICS_ENABLED ?? "false";
  if (dbMetrics !== "true" && dbMetrics !== "false")
    throw new Error("OTEL_DB_METRICS_ENABLED debe ser true o false.");
  const dbQueries = env.OTEL_DB_QUERIES_ENABLED ?? "false";
  if (dbQueries !== "true" && dbQueries !== "false")
    throw new Error("OTEL_DB_QUERIES_ENABLED debe ser true o false.");
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("OTEL_EXPORTER_OTLP_ENDPOINT debe ser una URL base HTTP/HTTPS válida.");
  }
  if (
    endpoint.length > 2048 ||
    /[\s?#]/.test(endpoint) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    (endpoint !== url.origin && endpoint !== url.origin + "/") ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && HTTP_COLLECTORS.has(url.origin)))
  )
    throw new Error(
      "Destino OTLP inválido: use HTTPS o el colector HTTP autorizado, sin credenciales, ruta, consulta ni fragmento.",
    );
  if ((env.OTEL_EXPORTER_OTLP_PROTOCOL || "http/protobuf") !== "http/protobuf")
    throw new Error("OTEL_EXPORTER_OTLP_PROTOCOL debe ser http/protobuf.");
  if (env.OTEL_EXPORTER_OTLP_HEADERS)
    throw new Error(
      "Use OTEL_EXPORTER_OTLP_HEADERS_FILE; no configure credenciales OTLP en variables de entorno.",
    );
  for (const key of Object.keys(env)) {
    if (
      /^OTEL_EXPORTER_OTLP_.+_(ENDPOINT|HEADERS|HEADERS_FILE|PROTOCOL|TIMEOUT)$/.test(key) &&
      env[key]
    )
      throw new Error(
        "No se admiten ajustes OTLP por señal; configure únicamente el destino y las opciones comunes.",
      );
  }
  const timeout = env.OTEL_EXPORTER_OTLP_TIMEOUT || "1000";
  if (!/^\d+$/.test(timeout) || Number(timeout) < 100 || Number(timeout) > 10000)
    throw new Error("OTEL_EXPORTER_OTLP_TIMEOUT debe ser un entero entre 100 y 10000 ms.");
  const propagators = (env.OTEL_PROPAGATORS || "baggage,tracecontext")
    .split(",")
    .map((value) => value.trim());
  if (
    propagators.length !== 2 ||
    new Set(propagators).size !== 2 ||
    !propagators.includes("baggage") ||
    !propagators.includes("tracecontext")
  )
    throw new Error("OTEL_PROPAGATORS debe contener baggage,tracecontext.");
  const signals = {};
  for (const signal of ["TRACES", "METRICS", "LOGS"]) {
    const exporter = env[`OTEL_${signal}_EXPORTER`] || "otlp";
    if (exporter !== "otlp" && exporter !== "none")
      throw new Error(`OTEL_${signal}_EXPORTER debe ser otlp o none.`);
    signals[signal.toLowerCase() + "Enabled"] = exporter === "otlp";
  }
  return {
    endpoint: url.origin,
    serviceName: metadata(env.OTEL_SERVICE_NAME, "app-inventario", "OTEL_SERVICE_NAME"),
    environment: metadata(
      env.OTEL_DEPLOYMENT_ENVIRONMENT,
      "production",
      "OTEL_DEPLOYMENT_ENVIRONMENT",
    ),
    serviceVersion: metadata(
      env.OTEL_SERVICE_VERSION || env.RELEASE_TAG,
      "unknown",
      "OTEL_SERVICE_VERSION/RELEASE_TAG",
    ),
    timeoutMillis: Number(timeout),
    headers: readHeaders(env.OTEL_EXPORTER_OTLP_HEADERS_FILE, headersRoot),
    dbMetricsEnabled: dbMetrics === "true",
    dbQueriesEnabled: dbQueries === "true",
    ...signals,
  };
}
