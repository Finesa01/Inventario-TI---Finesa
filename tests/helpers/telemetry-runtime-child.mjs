import { context, logs, metrics, trace } from "@opentelemetry/api";
import { createTelemetry, initializeTelemetry } from "../../deploy/platform/telemetry.mjs";

if (process.argv[2] === "disabled") {
  const result = initializeTelemetry({
    OTEL_SDK_DISABLED: "true",
    OTEL_EXPORTER_OTLP_ENDPOINT: process.argv[3],
  });
  console.log(
    JSON.stringify({
      disabled: result === null,
      started: globalThis[Symbol.for("finesa.telemetry.started")] === true,
    }),
  );
} else {
  const telemetry = createTelemetry({
    endpoint: process.argv[3],
    serviceName: "finesa-telemetry-test",
    environment: "validation",
    serviceVersion: "test",
    // The bulk test checks concurrent batch draining, not short export deadlines.
    timeoutMillis: process.argv[2] === "bulk" ? 1000 : 200,
    headers: { Authorization: "Bearer unit-private-auth" },
    tracesEnabled: true,
    metricsEnabled: true,
    logsEnabled: true,
  });
  const span = trace.getTracer("test").startSpan("synthetic.operation");
  context.with(trace.setSpan(context.active(), span), () => {
    logs.getLogger("test").emit({ body: "synthetic.log", context: context.active() });
    metrics.getMeter("test").createCounter("synthetic.metric").add(1);
  });
  span.end();
  if (process.argv[2] === "bulk") {
    const tracer = trace.getTracer("test");
    for (let index = 0; index < 400; index++) tracer.startSpan("synthetic.batch").end();
  }
  await telemetry.flush();
  await telemetry.shutdown();
  console.log(
    JSON.stringify({
      deliveries: telemetry.deliveries,
      failures: telemetry.failures,
      stopped: globalThis[Symbol.for("finesa.telemetry.started")] === false,
    }),
  );
}
