import {
  context,
  logs,
  metrics,
  ROOT_CONTEXT,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  trace,
  type Histogram,
} from "@opentelemetry/api";

const scope = "finesa.http";
const sdkStarted = Symbol.for("finesa.telemetry.started");
const methods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "DELETE",
  "CONNECT",
  "OPTIONS",
  "TRACE",
  "PATCH",
]);
const routes = new Set([
  "/",
  "/recuperar",
  "/restablecer",
  "/actas",
  "/actas/nueva",
  "/equipos",
  "/empleados",
  "/ajustes",
  "/auditoria",
  "/carga-masiva",
  "/catalogos",
  "/estadisticas",
  "/mi-portal",
  "/panel",
  "/proveedores",
  "/reabastecimiento",
  "/reportes",
  "/usuarios",
  "/api/session",
  "/api/events",
]);
const ignoredPaths = new Set([
  "/health/live",
  "/health/ready",
  "/sw.js",
  "/robots.txt",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/favicon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/logo-finesa-light.png",
  "/logo-finesa-dark.png",
]);
// Every result is a constant template, including backend object names and server function IDs.
// Add new routes here deliberately; never fall back to a URL, pathname or captured segment.
const routeTemplates: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/firmar\/[^/]+$/, "/firmar/{token}"],
  [/^\/actas\/[^/]+$/, "/actas/{id}"],
  [/^\/equipos\/[^/]+$/, "/equipos/{id}"],
  [/^\/empleados\/[^/]+$/, "/empleados/{id}"],
  [/^\/_server\/[^/]+$/, "/_server/{id}"],
  [/^\/api\/backend\/rest\/v1\/rpc\/[^/]+$/, "/api/backend/rest/v1/rpc/{function}"],
  [/^\/api\/backend\/rest\/v1\/[^/]+$/, "/api/backend/rest/v1/{resource}"],
  [/^\/api\/backend\/storage\/v1\/object\/.+$/, "/api/backend/storage/v1/object/{path}"],
  [
    /^\/api\/backend\/storage\/v1\/render\/image\/.+$/,
    "/api/backend/storage/v1/render/image/{path}",
  ],
];

let requestDuration: Histogram | undefined;

function safely<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    // Observability failures must never alter application behavior or log their own payloads.
    return undefined;
  }
}

export function isTelemetryEnabled() {
  const runtime = globalThis as typeof globalThis & { [key: symbol]: unknown };
  return (
    process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() !== "true" &&
    !!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() &&
    runtime[sdkStarted] === true
  );
}

function describeRequest(request: Request) {
  if (!isTelemetryEnabled()) return;

  const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  if (ignoredPaths.has(pathname) || pathname.startsWith("/assets/")) return;

  const route = routes.has(pathname)
    ? pathname
    : (routeTemplates.find(([pattern]) => pattern.test(pathname))?.[1] ?? "/_unmatched");
  return {
    attributes: {
      "http.request.method": methods.has(request.method) ? request.method : "_OTHER",
      "http.route": route,
    },
    startedAt: performance.now(),
  };
}

/**
 * Measures response creation, without reading or wrapping request/response bodies or streams.
 * Each request starts a fresh server trace. No incoming headers (including traceparent,
 * baggage and tracestate), full URLs, IDs or exception details enter telemetry.
 * The Node bootstrap sets sdkStarted only after registering the configured SDK providers.
 */
export async function observeRequest(
  request: Request,
  callback: () => Response | Promise<Response>,
): Promise<Response> {
  const observation = safely(() => describeRequest(request));
  if (!observation) return callback();

  const { attributes, startedAt } = observation;
  const span = safely(() =>
    trace
      .getTracer(scope)
      .startSpan(
        `${attributes["http.request.method"]} ${attributes["http.route"]}`,
        { kind: SpanKind.SERVER, attributes },
        ROOT_CONTEXT,
      ),
  );
  const requestContext = (span && safely(() => trace.setSpan(ROOT_CONTEXT, span))) || ROOT_CONTEXT;

  const complete = (status: number) => {
    safely(() => span?.setAttribute("http.response.status_code", status));
    if (status >= 500) safely(() => span?.setStatus({ code: SpanStatusCode.ERROR }));

    const duration = safely(() => Math.max(0, performance.now() - startedAt) / 1_000);
    if (duration === undefined || !Number.isFinite(duration)) return;
    const completedAttributes = { ...attributes, "http.response.status_code": status };
    safely(() => {
      requestDuration ??= metrics.getMeter(scope).createHistogram("http.server.request.duration", {
        unit: "s",
        description: "Time to create an HTTP response.",
        advice: {
          explicitBucketBoundaries: [
            0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
          ],
        },
      });
      requestDuration.record(duration, completedAttributes, requestContext);
    });
    safely(() =>
      logs.getLogger(scope).emit({
        body: status >= 500 ? "http.request.error" : "http.request.completed",
        severityNumber: status >= 500 ? SeverityNumber.ERROR : SeverityNumber.INFO,
        severityText: status >= 500 ? "ERROR" : "INFO",
        attributes: { ...completedAttributes, "http.server.request.duration": duration },
        context: requestContext,
      }),
    );
  };

  // Remember the promise inside the context callback: even if a faulty context manager
  // throws after invoking it, the application handler still executes exactly once.
  let pending: Promise<Response> | undefined;
  safely(() =>
    context.with(requestContext, () => {
      pending = Promise.resolve().then(callback);
    }),
  );
  pending ??= Promise.resolve().then(callback);

  try {
    const response = await pending;
    complete(response.status);
    return response;
  } catch (error) {
    complete(500);
    throw error;
  } finally {
    safely(() => span?.end());
  }
}
