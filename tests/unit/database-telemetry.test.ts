import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { context, logs, metrics, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";

const sdkStarted = Symbol.for("finesa.telemetry.started");
const runtime = globalThis as typeof globalThis & { [key: symbol]: unknown };
const previousSdkState = runtime[sdkStarted];
let spans: InMemorySpanExporter;
let records: InMemoryLogRecordExporter;
let measurements: InMemoryMetricExporter;
let tracer: TracerProvider;
let logger: LoggerProvider;
let meter: MeterProvider;
let manager: AsyncLocalStorageContextManager;
let databaseFetch: typeof fetch;
let observeRequest: typeof import("@/lib/telemetry.server").observeRequest;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("OTEL_SDK_DISABLED", "false");
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.invalid:4318");
  vi.stubEnv("SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("DEPLOYMENT_MODE", "local");
  runtime[sdkStarted] = true;
  spans = new InMemorySpanExporter();
  records = new InMemoryLogRecordExporter();
  measurements = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  tracer = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })] });
  logger = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter: records })],
  });
  meter = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({ exporter: measurements, exportIntervalMillis: 60_000 }),
    ],
  });
  manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  trace.setGlobalTracerProvider(tracer);
  logs.setGlobalLoggerProvider(logger);
  metrics.setGlobalMeterProvider(meter);
  ({ databaseFetch } = await import("@/lib/database-telemetry.server"));
  ({ observeRequest } = await import("@/lib/telemetry.server"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([tracer.shutdown(), logger.shutdown(), meter.shutdown()]);
  manager.disable();
  trace.disable();
  logs.disable();
  metrics.disable();
  context.disable();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (previousSdkState === undefined) delete runtime[sdkStarted];
  else runtime[sdkStarted] = previousSdkState;
});

async function flush() {
  await Promise.all([tracer.forceFlush(), logger.forceFlush(), meter.forceFlush()]);
}

function databaseSpans() {
  return spans.getFinishedSpans().filter((span) => span.kind === SpanKind.CLIENT);
}

function databaseLogs() {
  return records
    .getFinishedLogRecords()
    .filter((record) => String(record.body).startsWith("db.operation."));
}

function exportedTelemetry() {
  return JSON.stringify({
    spans: spans.getFinishedSpans().map((span) => ({
      name: span.name,
      attributes: span.attributes,
      status: span.status,
      events: span.events,
      links: span.links,
    })),
    logs: records
      .getFinishedLogRecords()
      .map((record) => ({ body: record.body, attributes: record.attributes })),
    metrics: measurements.getMetrics().flatMap((resource) => resource.scopeMetrics),
  });
}

describe("operaciones privadas de PostgREST", () => {
  it("correlaciona RPC, log y métrica con HTTP sin inspeccionar argumentos, cabeceras ni resultados", async () => {
    const request = new Request(
      "http://supabase.test/rest/v1/rpc/confirmar_firma?p_token=query-private",
      {
        method: "POST",
        headers: {
          authorization: "Bearer authorization-private",
          apikey: "apikey-private",
          cookie: "cookie-private",
          baggage: "email=employee@example.test",
        },
        body: JSON.stringify({
          p_acta: "id-private",
          p_token: "token-private",
          p_firma: "signature-private",
        }),
      },
    );
    const readHeader = vi.spyOn(request.headers, "get");
    const readBody = vi.spyOn(request, "text");
    const response = new Response("result-private", {
      status: 200,
      headers: { "set-cookie": "response-private" },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);

    expect(
      await observeRequest(new Request("http://app/firmar/link-private"), () =>
        databaseFetch(request),
      ),
    ).toBe(response);
    await flush();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(request, undefined);
    expect(request.bodyUsed).toBe(false);
    expect(response.bodyUsed).toBe(false);
    expect(readHeader).not.toHaveBeenCalled();
    expect(readBody).not.toHaveBeenCalled();
    const child = databaseSpans()[0]!;
    const parent = spans.getFinishedSpans().find((span) => span.kind === SpanKind.SERVER)!;
    expect(child.name).toBe("RPC.POST confirmar_firma");
    expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    expect(child.spanContext().traceId).toBe(parent.spanContext().traceId);
    expect(child.attributes).toEqual({
      "db.system.name": "postgresql",
      "db.system": "postgresql",
      "db.operation.name": "RPC.POST",
      "db.operation": "RPC.POST",
      "db.query.summary": "RPC.POST confirmar_firma",
      "finesa.db.interface": "postgrest",
      "finesa.db.rpc.name": "confirmar_firma",
      "db.stored_procedure.name": "confirmar_firma",
      "finesa.db.outcome": "success",
      "http.response.status_code": 200,
    });
    expect(databaseLogs()[0]?.spanContext).toEqual(child.spanContext());
    const metric = measurements
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === "db.client.operation.duration")!;
    expect(metric.descriptor.unit).toBe("s");
    expect(metric.descriptor.description).toContain("not SQL execution time");
    expect(metric.dataPoints[0]?.attributes).toEqual(child.attributes);
    expect(databaseLogs()[0]?.attributes["db.client.operation.duration"]).toBeGreaterThanOrEqual(0);
    for (const secret of [
      "supabase.test",
      "query-private",
      "authorization-private",
      "apikey-private",
      "cookie-private",
      "employee@example.test",
      "id-private",
      "token-private",
      "signature-private",
      "result-private",
      "response-private",
      "link-private",
      "p_acta",
      "p_token",
    ])
      expect(exportedTelemetry()).not.toContain(secret);
    expect(await response.text()).toBe("result-private");
  });

  it.each([
    ["/rest/v1/equipos", "GET", "REST.GET equipos", "db.collection.name", "equipos"],
    ["/rest/v1/profiles", "POST", "REST.POST profiles", "db.collection.name", "profiles"],
    ["/rest/v1/actas", "PATCH", "REST.PATCH actas", "db.collection.name", "actas"],
    [
      "/rest/v1/rpc/crear_pedido",
      "GET",
      "RPC.GET crear_pedido",
      "finesa.db.rpc.name",
      "crear_pedido",
    ],
    ["/rest/v1/secret-id", "PRIVATE_METHOD", "REST._OTHER _OTHER", "db.collection.name", "_OTHER"],
    ["/rest/v1/rpc/secret-function", "POST", "RPC.POST _OTHER", "finesa.db.rpc.name", "_OTHER"],
  ])("acota %s %s al catálogo", async (path, method, name, resourceKey, resource) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response()));
    await databaseFetch(`http://supabase.test${path}?id=eq.secret-id&select=email`, { method });
    await flush();
    expect(databaseSpans()[0]?.name).toBe(name);
    expect(databaseSpans()[0]?.attributes[resourceKey]).toBe(resource);
    const attributes = databaseSpans()[0]!.attributes;
    expect(attributes["db.system"]).toBe(attributes["db.system.name"]);
    expect(attributes["db.operation"]).toBe(attributes["db.operation.name"]);
    expect(attributes["db.query.summary"]).toBe(name);
    expect(
      attributes[path.startsWith("/rest/v1/rpc/") ? "db.stored_procedure.name" : "db.sql.table"],
    ).toBe(resource);
    // The gateway does not expose generated SQL: never fabricate a statement or namespace.
    expect(attributes).not.toHaveProperty("db.statement");
    expect(attributes).not.toHaveProperty("db.query.text");
    expect(attributes).not.toHaveProperty("db.name");
    expect(attributes).not.toHaveProperty("db.namespace");
    expect(exportedTelemetry()).not.toContain("secret");
    expect(exportedTelemetry()).not.toContain("PRIVATE_METHOD");
    expect(exportedTelemetry()).not.toContain("email");
  });

  it.each([200, 204, 400, 401, 403, 409, 429, 500, 503])(
    "conserva HTTP %i y clasifica el fallo de la operación sin leer la respuesta",
    async (status) => {
      const response = new Response(null, { status });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      expect(await databaseFetch("http://supabase.test/rest/v1/equipos")).toBe(response);
      await flush();
      expect(databaseSpans()[0]?.status.code).toBe(
        status >= 400 ? SpanStatusCode.ERROR : SpanStatusCode.UNSET,
      );
      expect(databaseLogs()[0]?.body).toBe(
        status >= 400 ? "db.operation.error" : "db.operation.completed",
      );
      expect(databaseSpans()[0]?.events).toEqual([]);
    },
  );

  it.each([true, false])(
    "preserva la excepción de transporte (asíncrona=%s) sin copiar mensaje, tipo ni stack",
    async (asynchronous) => {
      const error = new Error("Bearer private-credential, employee@example.test, private-query");
      error.name = "PrivateProviderError";
      error.stack = "private-stack";
      const fetchMock = vi.fn(() => {
        if (asynchronous) return Promise.reject(error);
        throw error;
      });
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        databaseFetch("http://supabase.test/rest/v1/equipos?token=private-token"),
      ).rejects.toBe(error);
      await flush();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(databaseSpans()[0]?.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(databaseLogs()[0]?.attributes["finesa.db.outcome"]).toBe("transport_error");
      expect(databaseLogs()[0]?.attributes).not.toHaveProperty("http.response.status_code");
      expect(exportedTelemetry()).not.toContain("private-");
      expect(exportedTelemetry()).not.toContain("PrivateProviderError");
      expect(exportedTelemetry()).not.toContain("employee@example.test");
    },
  );

  it.each([
    "http://other.test/rest/v1/equipos",
    "http://supabase.test/auth/v1/token",
    "http://supabase.test/storage/v1/object/sign/actas/private-file?token=private-token",
    "http://supabase.test/health/live",
    "http://supabase.test/rest/v1/equipos/private-id",
  ])("no clasifica como base de datos %s", async (url) => {
    const response = new Response();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    expect(await databaseFetch(url)).toBe(response);
    await flush();
    expect(spans.getFinishedSpans()).toHaveLength(0);
    expect(records.getFinishedLogRecords()).toHaveLength(0);
    expect(measurements.getMetrics()).toHaveLength(0);
  });

  it.each(["disabled", "endpoint", "sdk"])(
    "no registra sin configuración válida: %s",
    async (mode) => {
      if (mode === "disabled") vi.stubEnv("OTEL_SDK_DISABLED", "true");
      if (mode === "endpoint") vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
      if (mode === "sdk") runtime[sdkStarted] = false;
      const response = new Response();
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      expect(await databaseFetch("http://supabase.test/rest/v1/equipos")).toBe(response);
      await flush();
      expect(spans.getFinishedSpans()).toHaveLength(0);
      expect(records.getFinishedLogRecords()).toHaveLength(0);
      expect(measurements.getMetrics()).toHaveLength(0);
    },
  );

  it("conserva padres distintos para solicitudes HTTP concurrentes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await Promise.resolve();
        return new Response();
      }),
    );
    await Promise.all(
      ["actas", "equipos"].map((resource) =>
        observeRequest(new Request(`http://app/${resource}`), async () => {
          const active = trace.getSpan(context.active())!;
          const response = await databaseFetch(`http://supabase.test/rest/v1/${resource}`);
          expect(trace.getSpan(context.active())).toBe(active);
          return response;
        }),
      ),
    );
    await flush();
    expect(databaseSpans()).toHaveLength(2);
    for (const child of databaseSpans()) {
      const resource = child.attributes["db.collection.name"];
      const parent = spans.getFinishedSpans().find((span) => span.name === `GET /${resource}`)!;
      expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
      expect(child.spanContext().traceId).toBe(parent.spanContext().traceId);
    }
    expect(new Set(databaseSpans().map((span) => span.spanContext().traceId)).size).toBe(2);
  });

  it.each(["trace", "metric", "log", "context"])(
    "un fallo de telemetría %s no cambia el negocio",
    async (signal) => {
      const fail = () => {
        throw new Error("private-telemetry-error");
      };
      if (signal === "trace") vi.spyOn(trace, "getTracer").mockImplementation(fail);
      if (signal === "metric") vi.spyOn(metrics, "getMeter").mockImplementation(fail);
      if (signal === "log") vi.spyOn(logs, "getLogger").mockImplementation(fail);
      if (signal === "context") vi.spyOn(context, "with").mockImplementation(fail);
      const response = new Response("unaltered");
      const fetchMock = vi.fn().mockResolvedValueOnce(response);
      vi.stubGlobal("fetch", fetchMock);
      expect(await databaseFetch("http://supabase.test/rest/v1/equipos")).toBe(response);
      const error = new Error("private-business-error");
      fetchMock.mockRejectedValueOnce(error);
      await expect(databaseFetch("http://supabase.test/rest/v1/equipos")).rejects.toBe(error);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("observa el cliente administrador conservando el tratamiento de claves Supabase", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_private-admin");
    const fetchMock = vi.fn().mockResolvedValue(Response.json([]));
    vi.stubGlobal("fetch", fetchMock);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const result = await supabaseAdmin.from("equipos").select("id");
    await flush();
    expect(result.error).toBeNull();
    expect(databaseSpans()[0]?.name).toBe("REST.GET equipos");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("apikey")).toBe("sb_secret_private-admin");
    expect(headers.has("authorization")).toBe(false);
    expect(exportedTelemetry()).not.toContain("private-admin");
  });

  it("observa el cliente autenticado sin modificar su autorización", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(true));
    vi.stubGlobal("fetch", fetchMock);
    const { userSupabase } = await import("@/lib/browser-session.server");
    const client = userSupabase("private-session");
    const result = await client.rpc("sesion_ad_autorizada");
    await flush();
    expect(result.data).toBe(true);
    expect(databaseSpans()[0]?.name).toBe("RPC.POST sesion_ad_autorizada");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer private-session");
    expect(exportedTelemetry()).not.toContain("private-session");
  });

  it("observa el BFF conservando el streaming de su respuesta", async () => {
    const sessions = await import("@/lib/browser-session.server");
    vi.spyOn(sessions, "resolveBrowserSession").mockResolvedValue({
      session: {
        access: "private-session",
        refresh: "private-refresh",
        expires: 2_000_000_000,
        absolute: 2_000_000_000,
      },
      client: sessions.userSupabase("private-session"),
    });
    let completeBody!: () => void;
    const body = new ReadableStream({
      start(controller) {
        completeBody = () => {
          controller.enqueue(new TextEncoder().encode("private-result"));
          controller.close();
        };
      },
    });
    const upstream = new Response(body);
    const fetchMock = vi.fn().mockResolvedValue(upstream);
    vi.stubGlobal("fetch", fetchMock);
    const { handleBrowserBackend } = await import("@/lib/browser-backend.server");
    const response = await handleBrowserBackend(
      new Request("http://app/api/backend/rest/v1/equipos?email=eq.private-email"),
    );
    await flush();
    expect(response?.body).toBe(upstream.body);
    expect(response?.bodyUsed).toBe(false);
    expect(databaseSpans()[0]?.name).toBe("REST.GET equipos");
    expect(databaseSpans()).toHaveLength(1);
    completeBody();
    expect(await response!.text()).toBe("private-result");
    expect(exportedTelemetry()).not.toContain("private-");
  });
});
