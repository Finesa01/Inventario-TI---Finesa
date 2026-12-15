import { context, logs, metrics, propagation, trace, SeverityNumber } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { validateTelemetryConfig } from "./telemetry-config.mjs";
import { createDatabaseTelemetry } from "./database-telemetry.mjs";
import { createQueryTelemetry } from "./query-telemetry.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";

const startedKey = Symbol.for("finesa.telemetry.started");
const instanceKey = Symbol.for("finesa.telemetry.instance");

/** A deadline starts before DNS/TCP/TLS and also covers a stalled response body. */
export function createDeadlineAgent(
  protocol,
  timeoutMillis,
  options = {},
  deadline = () => performance.now() + timeoutMillis,
) {
  const Agent = protocol === "http:" ? HttpAgent : HttpsAgent;
  class DeadlineAgent extends Agent {
    addRequest(request, ...args) {
      // ClientRequest.setTimeout only covers socket inactivity after connecting.
      // Destroy the actual request, rather than leaving it alive behind Promise.race.
      const timer = setTimeout(
        () => {
          request.destroy(new Error("OTLP export deadline exceeded"));
        },
        Math.max(0, deadline() - performance.now()),
      );
      request.once("close", () => clearTimeout(timer));
      try {
        return super.addRequest(request, ...args);
      } catch (error) {
        clearTimeout(timer);
        throw error;
      }
    }
  }
  return new DeadlineAgent({
    keepAlive: true,
    // Preserve the native proxy behavior of the OTLP Node transport.
    proxyEnv: {
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
      no_proxy: process.env.no_proxy,
    },
    ...options,
  });
}

/** Called only with validated server configuration (or a controlled test receiver). */
export function createTelemetry(config) {
  if (globalThis[instanceKey]) return globalThis[instanceKey];
  const deliveries = { traces: 0, metrics: 0, logs: 0 };
  const failures = { traces: 0, metrics: 0, logs: 0 };
  const exportDeadlines = new AsyncLocalStorage();
  const agents = new Set();
  let lastWarning = 0;
  function trackExporter(exporter, signal) {
    const send = exporter.export.bind(exporter);
    exporter.export = (items, done) => {
      const complete = (result) => {
        if (result.code === 0) deliveries[signal]++;
        else {
          failures[signal]++;
          if (Date.now() - lastWarning >= 60_000) {
            lastWarning = Date.now();
            // Never print exporter exceptions: they can contain authorization headers.
            console.warn(
              "[telemetria] No se pudo entregar un lote a SigNoz; la aplicación continúa.",
            );
          }
        }
        done(result);
      };
      try {
        // Retries share the original deadline; each concurrent export has its own.
        exportDeadlines.run(performance.now() + config.timeoutMillis, () => send(items, complete));
      } catch {
        complete({ code: 1 });
      }
    };
    return exporter;
  }
  const resource = resourceFromAttributes({
    "service.name": config.serviceName,
    "service.version": config.serviceVersion,
    "deployment.environment.name": config.environment,
    "telemetry.sdk.name": "opentelemetry",
    "telemetry.sdk.language": "nodejs",
  });
  const exporterOptions = (signal) => ({
    url: `${config.endpoint.replace(/\/$/, "")}/v1/${signal}`,
    headers: config.headers,
    timeoutMillis: config.timeoutMillis,
    // Trace forceFlush sends all queued batches concurrently (1024/128 + one in flight).
    concurrencyLimit: signal === "traces" ? 9 : 1,
    compression: "none",
    httpAgentOptions: (protocol) => {
      const agent = createDeadlineAgent(
        protocol,
        config.timeoutMillis,
        {},
        () => exportDeadlines.getStore() ?? performance.now() + config.timeoutMillis,
      );
      agents.add(agent);
      return agent;
    },
  });
  const batchOptions = {
    maxQueueSize: 1024,
    maxExportBatchSize: 128,
    scheduledDelayMillis: 5000,
    exportTimeoutMillis: config.timeoutMillis,
  };
  const traceProvider = new TracerProvider({
    resource,
    spanLimits: { attributeCountLimit: 16, attributeValueLengthLimit: 128, eventCountLimit: 0 },
    spanProcessors: config.tracesEnabled
      ? [
          new BatchSpanProcessor({
            ...batchOptions,
            exporter: trackExporter(new OTLPTraceExporter(exporterOptions("traces")), "traces"),
          }),
        ]
      : [],
  });
  const logProvider = new LoggerProvider({
    resource,
    // The only long attribute is validated/redacted SQL (bounded to 8 KiB).
    logRecordLimits: { attributeCountLimit: 16, attributeValueLengthLimit: 8192 },
    processors: config.logsEnabled
      ? [
          new BatchLogRecordProcessor({
            ...batchOptions,
            exporter: trackExporter(new OTLPLogExporter(exporterOptions("logs")), "logs"),
          }),
        ]
      : [],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: config.metricsEnabled
      ? [
          new PeriodicExportingMetricReader({
            exporter: trackExporter(new OTLPMetricExporter(exporterOptions("metrics")), "metrics"),
            exportIntervalMillis: 30_000,
            exportTimeoutMillis: config.timeoutMillis,
          }),
        ]
      : [],
  });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
    }),
  );
  trace.setGlobalTracerProvider(traceProvider);
  logs.setGlobalLoggerProvider(logProvider);
  metrics.setGlobalMeterProvider(meterProvider);
  if (config.metricsEnabled) {
    const meter = meterProvider.getMeter("finesa.runtime");
    meter
      .createObservableGauge("process.memory.usage", { unit: "By" })
      .addCallback((result) => result.observe(process.memoryUsage().rss));
    meter
      .createObservableGauge("process.uptime", { unit: "s" })
      .addCallback((result) => result.observe(process.uptime()));
    meter.createObservableCounter("finesa.telemetry.export.failures").addCallback((result) => {
      for (const signal of Object.keys(failures)) result.observe(failures[signal], { signal });
    });
  }
  const providers = [traceProvider, logProvider, meterProvider];
  let closing;
  const instance = {
    deliveries,
    failures,
    database: undefined,
    queries: undefined,
    async flush() {
      await Promise.allSettled(
        providers.map((provider) =>
          provider.forceFlush({ timeoutMillis: config.timeoutMillis + 500 }),
        ),
      );
    },
    shutdown() {
      if (closing) return closing;
      globalThis[startedKey] = false;
      closing = Promise.allSettled([instance.database?.stop(), instance.queries?.stop()]).then(
        async () => {
          await Promise.allSettled(providers.map((provider) => provider.shutdown()));
          for (const agent of agents) agent.destroy();
          exportDeadlines.disable();
          contextManager.disable();
        },
      );
      return closing;
    },
  };
  globalThis[instanceKey] = instance;
  globalThis[startedKey] = true;
  // srvx closes HTTP connections on SIGTERM; flush after in-flight work drains.
  process.once("beforeExit", () => {
    void instance.shutdown();
  });
  return instance;
}

export function initializeTelemetry(env = process.env) {
  const config = validateTelemetryConfig(env);
  if (!config) return null;
  const instance = createTelemetry(config);
  if (config.dbMetricsEnabled && config.metricsEnabled && !instance.database) {
    instance.database = createDatabaseTelemetry({
      env,
      meter: metrics.getMeter("finesa.postgresql"),
      logger: logs.getLogger("finesa.postgresql"),
    });
  }
  if (
    config.dbQueriesEnabled &&
    (config.metricsEnabled || config.logsEnabled) &&
    !instance.queries
  ) {
    instance.queries = createQueryTelemetry({
      env,
      meter: metrics.getMeter("finesa.postgresql.queries"),
      logger: logs.getLogger("finesa.postgresql.queries"),
    });
  }
  return instance;
}

/** Real statement statistics, sanitized before OTLP. Never prints SQL or application rows. */
export async function probeQueryTelemetry(env = process.env) {
  const config = validateTelemetryConfig(env);
  if (!config?.dbQueriesEnabled || !config.metricsEnabled || !config.logsEnabled)
    throw new Error("Active OTEL_DB_QUERIES_ENABLED y los exportadores de métricas y logs.");
  const instance = initializeTelemetry(env);
  try {
    const result = await instance.queries.collect();
    await instance.flush();
    if (
      !result.ok ||
      !result.queries ||
      !instance.deliveries.metrics ||
      !instance.deliveries.logs ||
      instance.failures.metrics ||
      instance.failures.logs
    )
      throw new Error("No se confirmó la recepción de consultas PostgreSQL redactadas.");
    return { queries: result.queries, omitted: result.omitted };
  } finally {
    await instance.shutdown();
  }
}

/** Explicit real aggregate snapshot; no business rows, credentials or raw errors are returned. */
export async function probeDatabaseTelemetry(env = process.env) {
  const config = validateTelemetryConfig(env);
  if (!config?.dbMetricsEnabled || !config.metricsEnabled)
    throw new Error("Active OTEL_DB_METRICS_ENABLED y el exportador de métricas.");
  const instance = initializeTelemetry(env);
  try {
    const result = await instance.database.collect();
    await instance.flush();
    if (!result.ok || !instance.deliveries.metrics)
      throw new Error("No se confirmó la recepción de métricas PostgreSQL.");
    return result.points;
  } finally {
    await instance.shutdown();
  }
}

/** Explicit synthetic test; never reads inventory records or sends email. */
export async function probeTelemetry(env = process.env) {
  const config = validateTelemetryConfig(env);
  if (!config) throw new Error("La telemetría está desactivada; complete la configuración OTEL.");
  const accepted = ["traces", "metrics", "logs"].filter((signal) => config[`${signal}Enabled`]);
  if (!accepted.length)
    throw new Error("Active al menos un exportador OTLP para comprobar la entrega.");
  const instance = createTelemetry(config);
  const span = trace.getTracer("finesa.delivery-check").startSpan("telemetry.delivery.check");
  context.with(trace.setSpan(context.active(), span), () => {
    logs.getLogger("finesa.delivery-check").emit({
      severityNumber: SeverityNumber.INFO,
      severityText: "INFO",
      body: "telemetry.delivery.check",
      attributes: { "finesa.synthetic": true },
    });
    metrics
      .getMeter("finesa.delivery-check")
      .createCounter("finesa.telemetry.delivery.check")
      .add(1);
  });
  span.end();
  await instance.flush();
  const missing = accepted.filter((signal) => !instance.deliveries[signal]);
  await instance.shutdown();
  if (missing.length)
    throw new Error(
      `El colector no confirmó recepción de: ${missing.join(", ")}. Revise red, receptor y autenticación.`,
    );
  return accepted;
}
