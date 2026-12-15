import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const otel = vi.hoisted(() => ({
  rootContext: { root: true },
  requestContext: { trace: "server-generated-context" },
  getTracer: vi.fn(),
  startSpan: vi.fn(),
  setSpan: vi.fn(),
  withContext: vi.fn(),
  setAttribute: vi.fn(),
  setStatus: vi.fn(),
  recordException: vi.fn(),
  end: vi.fn(),
  getMeter: vi.fn(),
  createHistogram: vi.fn(),
  record: vi.fn(),
  getLogger: vi.fn(),
  emit: vi.fn(),
  handler: vi.fn(),
}));

vi.mock("@opentelemetry/api", () => ({
  ROOT_CONTEXT: otel.rootContext,
  SpanKind: { SERVER: 1 },
  SpanStatusCode: { ERROR: 2 },
  trace: { getTracer: otel.getTracer, setSpan: otel.setSpan },
  metrics: { getMeter: otel.getMeter },
  context: { with: otel.withContext },
  logs: { getLogger: otel.getLogger },
  SeverityNumber: { INFO: 9, ERROR: 17 },
}));
vi.mock("@tanstack/react-start/server", () => ({
  createStartHandler: () => otel.handler,
  defaultStreamHandler: vi.fn(),
}));

const sdkStarted = Symbol.for("finesa.telemetry.started");
const runtime = globalThis as typeof globalThis & { [key: symbol]: unknown };
const previousSdkState = runtime[sdkStarted];
let observeRequest: typeof import("@/lib/telemetry.server").observeRequest;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv("OTEL_SDK_DISABLED", "false");
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.test:4318");
  vi.stubEnv("DEPLOYMENT_MODE", "local");
  runtime[sdkStarted] = true;
  otel.getTracer.mockReturnValue({ startSpan: otel.startSpan });
  otel.startSpan.mockReturnValue({
    setAttribute: otel.setAttribute,
    setStatus: otel.setStatus,
    recordException: otel.recordException,
    end: otel.end,
  });
  otel.setSpan.mockReturnValue(otel.requestContext);
  otel.withContext.mockImplementation((_context, callback) => callback());
  otel.getMeter.mockReturnValue({ createHistogram: otel.createHistogram });
  otel.createHistogram.mockReturnValue({ record: otel.record });
  otel.getLogger.mockReturnValue({ emit: otel.emit });
  ({ observeRequest } = await import("@/lib/telemetry.server"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (previousSdkState === undefined) delete runtime[sdkStarted];
  else runtime[sdkStarted] = previousSdkState;
});

function exportedTelemetry() {
  return JSON.stringify({
    spans: otel.startSpan.mock.calls,
    attributes: otel.setAttribute.mock.calls,
    statuses: otel.setStatus.mock.calls,
    exceptions: otel.recordException.mock.calls,
    metrics: otel.record.mock.calls,
    logs: otel.emit.mock.calls,
  });
}

describe("observabilidad HTTP privada", () => {
  it("correlaciona las señales sin leer cabeceras ni cuerpos y conserva la respuesta", async () => {
    const request = new Request("https://internal.test/firmar/secret-link?token=query-secret", {
      method: "POST",
      body: "body-secret",
      headers: {
        authorization: "Bearer credential-secret",
        cookie: "session=cookie-secret",
        "x-forwarded-for": "192.0.2.123",
        "user-agent": "private-browser",
        traceparent: "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
        tracestate: "tenant=private-tenant",
        baggage: "email=employee@example.test",
      },
    });
    const readHeader = vi.spyOn(request.headers, "get");
    const readBody = vi.spyOn(request, "text");
    const response = new Response("response-secret", {
      status: 201,
      headers: { "set-cookie": "secret=response-cookie" },
    });
    const handler = vi.fn(() => response);
    vi.spyOn(performance, "now").mockReturnValueOnce(1_000).mockReturnValueOnce(2_250);

    expect(await observeRequest(request, handler)).toBe(response);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(response.bodyUsed).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(readHeader).not.toHaveBeenCalled();
    expect(readBody).not.toHaveBeenCalled();
    expect(otel.startSpan).toHaveBeenCalledWith(
      "POST /firmar/{token}",
      {
        kind: 1,
        attributes: { "http.request.method": "POST", "http.route": "/firmar/{token}" },
      },
      otel.rootContext,
    );
    expect(otel.emit).toHaveBeenCalledWith({
      body: "http.request.completed",
      severityNumber: 9,
      severityText: "INFO",
      attributes: {
        "http.request.method": "POST",
        "http.route": "/firmar/{token}",
        "http.response.status_code": 201,
        "http.server.request.duration": 1.25,
      },
      context: otel.requestContext,
    });
    expect(otel.createHistogram).toHaveBeenCalledWith(
      "http.server.request.duration",
      expect.objectContaining({ unit: "s" }),
    );
    expect(otel.record).toHaveBeenCalledWith(
      1.25,
      {
        "http.request.method": "POST",
        "http.route": "/firmar/{token}",
        "http.response.status_code": 201,
      },
      otel.requestContext,
    );
    expect(otel.setStatus).not.toHaveBeenCalled();
    expect(otel.end).toHaveBeenCalledOnce();
    const exported = exportedTelemetry();
    for (const secret of [
      "internal.test",
      "secret-link",
      "query-secret",
      "body-secret",
      "credential-secret",
      "cookie-secret",
      "192.0.2.123",
      "private-browser",
      "aaaaaaaa",
      "bbbbbbbb",
      "private-tenant",
      "employee@example.test",
      "response-secret",
      "response-cookie",
      "authorization",
      "baggage",
      "tracestate",
      "traceparent",
    ])
      expect(exported).not.toContain(secret);
    expect(await response.text()).toBe("response-secret");
  });

  it.each([
    ["/actas/secret-id", "/actas/{id}"],
    ["/actas/nueva", "/actas/nueva"],
    ["/equipos/secret-id/", "/equipos/{id}"],
    ["/empleados/secret-id", "/empleados/{id}"],
    ["/_server/secret-function-id", "/_server/{id}"],
    ["/api/backend/rest/v1/secret-resource", "/api/backend/rest/v1/{resource}"],
    ["/api/backend/rest/v1/rpc/secret-function", "/api/backend/rest/v1/rpc/{function}"],
    [
      "/api/backend/storage/v1/object/sign/actas/secret-id/file.pdf",
      "/api/backend/storage/v1/object/{path}",
    ],
    [
      "/api/backend/storage/v1/render/image/private/actas/secret-id.png",
      "/api/backend/storage/v1/render/image/{path}",
    ],
    ["/unknown/secret-id", "/_unmatched"],
    ["/firmar/secret-token/secret-extra", "/_unmatched"],
    ["/secret@example.test", "/_unmatched"],
  ])("limita la cardinalidad de %s", async (path, expected) => {
    await observeRequest(
      new Request(`http://internal.test${path}?token=secret-query`),
      () => new Response(),
    );
    expect(otel.emit.mock.calls[0]?.[0].attributes["http.route"]).toBe(expected);
    expect(exportedTelemetry()).not.toContain("secret");
    expect(exportedTelemetry()).not.toContain("internal.test");
  });

  it("agrupa métodos no estándar sin registrar el valor original", async () => {
    await observeRequest(
      new Request("http://app/panel", { method: "SECRET_METHOD" }),
      () => new Response(),
    );
    expect(otel.emit.mock.calls[0]?.[0].attributes["http.request.method"]).toBe("_OTHER");
    expect(exportedTelemetry()).not.toContain("SECRET_METHOD");
  });

  it.each([400, 401, 403, 404, 429, 500, 503])(
    "clasifica HTTP %i sin convertir 4xx en error del servidor",
    async (status) => {
      const response = new Response(null, { status });
      expect(await observeRequest(new Request("http://app/panel"), () => response)).toBe(response);
      if (status >= 500) expect(otel.setStatus).toHaveBeenCalledWith({ code: 2 });
      else expect(otel.setStatus).not.toHaveBeenCalled();
      expect(otel.emit.mock.calls[0]?.[0].body).toBe(
        status >= 500 ? "http.request.error" : "http.request.completed",
      );
      expect(otel.recordException).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "propaga intacta una excepción (asíncrona=%s) sin mensaje, tipo ni stack",
    async (asynchronous) => {
      const error = new Error("employee@example.test token=exception-secret");
      error.name = "PrivateExceptionName";
      error.stack = "private stack with credentials";
      const handler = vi.fn(() => {
        if (asynchronous) return Promise.reject(error);
        throw error;
      });
      await expect(
        observeRequest(new Request("http://app/firmar/token-secret"), handler),
      ).rejects.toBe(error);
      expect(handler).toHaveBeenCalledOnce();
      expect(otel.emit.mock.calls[0]?.[0].body).toBe("http.request.error");
      expect(otel.emit.mock.calls[0]?.[0].attributes["http.response.status_code"]).toBe(500);
      expect(otel.setStatus).toHaveBeenCalledWith({ code: 2 });
      expect(otel.end).toHaveBeenCalledOnce();
      expect(otel.recordException).not.toHaveBeenCalled();
      for (const secret of [error.message, error.name, error.stack, "token-secret"]) {
        expect(exportedTelemetry()).not.toContain(secret);
      }
    },
  );

  it.each(["/health/live", "/health/ready/", "/assets/app-secret.js", "/favicon.ico", "/sw.js"])(
    "omite %s y conserva la respuesta",
    async (path) => {
      const response = new Response("ok");
      const handler = vi.fn(() => response);
      expect(await observeRequest(new Request(`http://app${path}?token=secret`), handler)).toBe(
        response,
      );
      expect(handler).toHaveBeenCalledOnce();
      expect(otel.getTracer).not.toHaveBeenCalled();
      expect(otel.getMeter).not.toHaveBeenCalled();
      expect(otel.getLogger).not.toHaveBeenCalled();
    },
  );

  it.each(["disabled", "no-endpoint", "no-sdk"])("no emite telemetría con %s", async (setting) => {
    if (setting === "disabled") vi.stubEnv("OTEL_SDK_DISABLED", " TRUE ");
    if (setting === "no-endpoint") vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "  ");
    if (setting === "no-sdk") delete runtime[sdkStarted];
    const response = new Response();
    expect(await observeRequest(new Request("http://app/panel"), () => response)).toBe(response);
    expect(otel.getTracer).not.toHaveBeenCalled();
    expect(otel.getMeter).not.toHaveBeenCalled();
    expect(otel.getLogger).not.toHaveBeenCalled();
    const error = new Error("unchanged");
    const handler = vi.fn(() => {
      throw error;
    });
    await expect(observeRequest(new Request("http://app/panel"), handler)).rejects.toBe(error);
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each([
    "getTracer",
    "startSpan",
    "setSpan",
    "withContext",
    "setAttribute",
    "setStatus",
    "getMeter",
    "createHistogram",
    "record",
    "getLogger",
    "emit",
    "end",
  ] as const)(
    "aísla un fallo de %s de las respuestas y excepciones del negocio",
    async (operation) => {
      otel[operation].mockImplementation(() => {
        throw new Error("telemetry-secret");
      });
      const response = new Response(null, { status: 503 });
      const handler = vi.fn(() => response);
      expect(await observeRequest(new Request("http://app/panel"), handler)).toBe(response);
      expect(handler).toHaveBeenCalledOnce();
      const error = new Error("application-secret");
      const failingHandler = vi.fn(() => Promise.reject(error));
      await expect(observeRequest(new Request("http://app/panel"), failingHandler)).rejects.toBe(
        error,
      );
      expect(failingHandler).toHaveBeenCalledOnce();
      expect(exportedTelemetry()).not.toContain("telemetry-secret");
      expect(exportedTelemetry()).not.toContain("application-secret");
    },
  );

  it("no repite el handler si el gestor de contexto falla después de invocarlo", async () => {
    otel.withContext.mockImplementation((_context, callback) => {
      callback();
      throw new Error("context failure");
    });
    const response = new Response();
    const handler = vi.fn(() => response);
    expect(await observeRequest(new Request("http://app/panel"), handler)).toBe(response);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("incluye el rechazo de seguridad y la respuesta protegida del servidor completo", async () => {
    const server = (await import("../../src/server")).default;
    const response = await server.fetch(
      new Request("http://app/panel", {
        headers: { origin: "https://external.test" },
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(otel.handler).not.toHaveBeenCalled();
    expect(otel.emit.mock.calls[0]?.[0].attributes["http.response.status_code"]).toBe(403);
  });
});
