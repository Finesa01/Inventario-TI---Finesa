import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createDeadlineAgent, probeTelemetry } from "../deploy/platform/telemetry.mjs";

const fixture = fileURLToPath(
  new URL("../tests/helpers/telemetry-runtime-child.mjs", import.meta.url),
);

test("la comprobación no informa entrega si las tres señales están desactivadas", async () => {
  await assert.rejects(
    probeTelemetry({
      OTEL_SDK_DISABLED: "false",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://172.18.116.29:4318",
      OTEL_TRACES_EXPORTER: "none",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_LOGS_EXPORTER: "none",
    }),
    /al menos un exportador/,
  );
  assert.notEqual(globalThis[Symbol.for("finesa.telemetry.started")], true);
});
function child(mode, endpoint) {
  return new Promise((resolve, reject) => {
    const process = spawn(globalThis.process.execPath, [fixture, mode, endpoint], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    process.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    process.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timeout = setTimeout(() => {
      process.kill();
      reject(new Error("La telemetría no terminó dentro del límite."));
    }, 8000);
    process.on("error", reject);
    process.on("exit", (code) => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr });
    });
  });
}
async function receiver(t, respond) {
  const server = createServer(respond);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function untilRequestCloses(url, agent) {
  return new Promise((resolve) => {
    let error;
    const request = httpRequest(url, { agent, method: "POST" });
    const watchdog = setTimeout(() => request.destroy(new Error("test watchdog")), 2000);
    request.on("error", (caught) => {
      error = caught;
    });
    request.on("response", (response) => {
      response.on("error", () => {});
      response.resume();
    });
    request.on("close", () => {
      clearTimeout(watchdog);
      resolve(error);
    });
    request.end("synthetic");
  });
}

test("el plazo absoluto destruye la petición aunque DNS y conexión no terminen", async (t) => {
  let resolving = false;
  const deadline = performance.now() + 100;
  const agent = createDeadlineAgent(
    "http:",
    1000,
    {
      proxyEnv: {},
      // Controlled DNS: deliberately never call back, so no remote connection is made.
      lookup() {
        resolving = true;
      },
    },
    () => deadline,
  );
  t.after(() => agent.destroy());
  const startedAt = performance.now();
  const error = await untilRequestCloses("http://pending.invalid/v1/traces", agent);
  assert.equal(resolving, true);
  assert.equal(error?.message, "OTLP export deadline exceeded");
  assert.ok(performance.now() - startedAt < 1000);
});

test("el plazo absoluto también corta una respuesta que sigue enviando datos", async (t) => {
  let chunks = 0;
  const endpoint = await receiver(t, (_request, response) => {
    response.writeHead(200);
    const interval = setInterval(() => {
      chunks++;
      response.write("synthetic");
    }, 20);
    response.on("close", () => clearInterval(interval));
  });
  const agent = createDeadlineAgent("http:", 150, { proxyEnv: {} });
  t.after(() => agent.destroy());
  const error = await untilRequestCloses(endpoint, agent);
  assert.ok(chunks > 1);
  assert.equal(error?.message, "OTLP export deadline exceeded");
});

test("exporta las tres señales OTLP protobuf con nombre de servicio y termina limpiamente", async (t) => {
  const received = [];
  const endpoint = await receiver(t, (request, response) => {
    const parts = [];
    request.on("data", (chunk) => parts.push(chunk));
    request.on("end", () => {
      received.push({
        path: request.url,
        type: request.headers["content-type"],
        body: Buffer.concat(parts),
      });
      response.writeHead(200, { "Content-Type": "application/x-protobuf" });
      response.end();
    });
  });
  const result = await child("send", endpoint);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim());
  assert.equal(report.stopped, true);
  for (const signal of ["traces", "metrics", "logs"]) {
    assert.ok(report.deliveries[signal] >= 1);
    assert.equal(report.failures[signal], 0);
    const packet = received.find((record) => record.path === `/v1/${signal}`);
    assert.equal(packet?.type, "application/x-protobuf");
    assert.ok(packet.body.includes(Buffer.from("finesa-telemetry-test")));
    assert.ok(packet.body.includes(Buffer.from("validation")));
  }
  assert.ok(
    received
      .find((packet) => packet.path === "/v1/logs")
      .body.includes(Buffer.from("synthetic.log")),
  );
  assert.doesNotMatch(result.stdout + result.stderr, /unit-private-auth/);
});

test("un colector que no responde tiene espera acotada y no revela credenciales ni bloquea el cierre", async (t) => {
  const endpoint = await receiver(t, () => {});
  const startedAt = Date.now();
  const result = await child("send", endpoint);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim());
  assert.equal(report.stopped, true);
  assert.ok(Object.values(report.failures).some((count) => count > 0));
  assert.ok(Date.now() - startedAt < 6000);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /unit-private-auth|Authorization|Bearer|127\.0\.0\.1/,
  );
});

test("desactivada no registra proveedores ni envía peticiones", async (t) => {
  let count = 0;
  const endpoint = await receiver(t, (_request, response) => {
    count++;
    response.end();
  });
  const result = await child("disabled", endpoint);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), { disabled: true, started: false });
  assert.equal(count, 0);
});

test("vacía varios lotes de trazas sin descartar los lotes concurrentes al cerrar", async (t) => {
  let batches = 0;
  const endpoint = await receiver(t, (request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.url === "/v1/traces") batches++;
      // Keep batches in flight together to exercise the exporter concurrency limit.
      setTimeout(() => {
        response.writeHead(200, { "Content-Type": "application/x-protobuf" });
        response.end();
      }, 20);
    });
  });
  const result = await child("bulk", endpoint);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim());
  assert.ok(batches >= 4);
  assert.equal(report.failures.traces, 0);
});
