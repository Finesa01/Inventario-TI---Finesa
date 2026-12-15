import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueryTelemetry } from "../deploy/platform/query-telemetry.mjs";

function sample(overrides = {}) {
  return {
    schema_version: 1,
    available: true,
    sampled_at_unix_seconds: 1797350400,
    stats_reset_unix_seconds: 1797300000,
    queries: [
      {
        query_id: "12345",
        query_text: "select id from public.equipos where serie = 'PRIVATE-SERIAL' and id = 123",
        calls: 10,
        total_exec_time_ms: 300,
        mean_exec_time_ms: 30,
        max_exec_time_ms: 100,
        rows: 9,
        stats_since_unix_seconds: 1797300000,
      },
    ],
    ...overrides,
  };
}
function fixture(options = {}) {
  const callbacks = new Map();
  const logs = [];
  const errors = [];
  const collector = createQueryTelemetry({
    env: { SUPABASE_URL: "http://127.0.0.1:8000", SUPABASE_SERVICE_ROLE_KEY: "PRIVATE-KEY" },
    autoStart: false,
    meter: {
      createObservableGauge(name) {
        return {
          addCallback(callback) {
            callbacks.set(name, callback);
          },
        };
      },
      createCounter(name) {
        return {
          add(value, attributes) {
            errors.push({ name, value, attributes });
          },
        };
      },
    },
    logger: { emit: (log) => logs.push(log) },
    fetchImpl: async () => Response.json(sample()),
    ...options,
  });
  const points = () =>
    [...callbacks].flatMap(([name, callback]) => {
      const result = [];
      callback({ observe: (value, attributes) => result.push({ name, value, attributes }) });
      return result;
    });
  return { collector, logs, errors, points };
}

test("queries are real cumulative snapshots, redacted before export and not repeated when unchanged", async (t) => {
  let value = sample();
  const f = fixture({
    fetchImpl: async (url, init) => {
      assert.equal(url.pathname, "/rest/v1/rpc/telemetry_query_snapshot");
      assert.equal(init.body, "{}");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, "Bearer PRIVATE-KEY");
      return Response.json(value);
    },
  });
  t.after(() => f.collector.stop());
  assert.deepEqual(await f.collector.collect(), { ok: true, queries: 1, omitted: 0 });
  const queryLog = f.logs.find((log) => log.body === "db.postgresql.query.summary");
  assert(queryLog.attributes["db.query.text"].includes("equipos"));
  assert.equal(queryLog.attributes["db.system"], "postgresql");
  assert.equal(queryLog.attributes["finesa.db.aggregation"], "cumulative");
  assert(!JSON.stringify([f.logs, f.points()]).includes("PRIVATE"));
  assert(f.points().some((point) => point.name.endsWith("execution.time") && point.value === 0.3));
  assert(f.points().every((point) => !Object.hasOwn(point.attributes, "db.statement")));
  await f.collector.collect();
  assert.equal(f.logs.length, 1);
  value = sample({ queries: [{ ...value.queries[0], calls: 11 }] });
  await f.collector.collect();
  assert.equal(f.logs.length, 2);
  value = sample({ stats_reset_unix_seconds: 1797350000 });
  await f.collector.collect();
  assert.equal(f.logs.length, 3);
});

test("omits unsafe statements, clears stale or failed snapshots, reports unavailable honestly", async (t) => {
  let clock = 0;
  let response = () =>
    Response.json(
      sample({
        queries: [
          {
            ...sample().queries[0],
            query_text: 'select "private.person@finesa.com.co" from public.equipos',
          },
        ],
      }),
    );
  const f = fixture({ now: () => clock, fetchImpl: async () => response() });
  t.after(() => f.collector.stop());
  assert.deepEqual(await f.collector.collect(), { ok: true, queries: 0, omitted: 1 });
  assert.equal(f.logs.length, 0);
  response = () => Response.json(sample());
  await f.collector.collect();
  assert(f.points().some((point) => point.name.endsWith("calls")));
  clock = 60001;
  assert(!f.points().some((point) => point.name.endsWith("calls")));
  response = () => Response.json({ message: "PRIVATE-CREDENTIAL" }, { status: 403 });
  assert.deepEqual(await f.collector.collect(), { ok: false, code: "permission_denied" });
  assert(!JSON.stringify(f.logs).includes("PRIVATE"));
  response = () => Response.json(sample({ available: false, queries: [] }));
  assert.deepEqual(await f.collector.collect(), { ok: false, queries: 0, omitted: 0 });
  assert(
    f.points().some((point) => point.name.endsWith("collection.success") && point.value === 0),
  );
});

test("validates full schema and bounded response before processing any query", async (t) => {
  let response;
  const f = fixture({ fetchImpl: async () => response });
  t.after(() => f.collector.stop());
  for (const value of [
    sample({ schema_version: 2 }),
    sample({ extra: "PRIVATE" }),
    sample({ queries: new Array(21).fill(sample().queries[0]) }),
    sample({ queries: [{ ...sample().queries[0], query_id: "unsafe-label" }] }),
    sample({ queries: [{ ...sample().queries[0], calls: "10" }] }),
    sample({ queries: [{ ...sample().queries[0], total_exec_time_ms: -1 }] }),
    sample({ queries: [{ ...sample().queries[0], query_text: "x".repeat(16385) }] }),
    sample({ available: false }),
    sample({ queries: [sample().queries[0], sample().queries[0]] }),
  ]) {
    response = Response.json(value);
    assert.deepEqual(await f.collector.collect(), { ok: false, code: "invalid_response" });
  }
  response = new Response("x".repeat(512 * 1024 + 1), {
    headers: { "content-type": "application/json" },
  });
  assert.deepEqual(await f.collector.collect(), { ok: false, code: "invalid_response" });
  response = new Response("{}", { headers: { "content-type": "text/plain" } });
  assert.deepEqual(await f.collector.collect(), { ok: false, code: "invalid_response" });
  assert(!f.logs.some((log) => log.body === "db.postgresql.query.summary"));
});

test("concurrent polls share a request; deadline and stop abort it; no raw errors escape", async () => {
  let calls = 0;
  let signal;
  const f = fixture({
    timeoutMillis: 30,
    fetchImpl: (_url, options) => {
      calls++;
      signal = options.signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("PRIVATE-TIMEOUT-DETAIL")), {
          once: true,
        }),
      );
    },
  });
  const first = f.collector.collect();
  assert.equal(first, f.collector.collect());
  assert.deepEqual(await first, { ok: false, code: "timeout" });
  assert.equal(calls, 1);
  assert(signal.aborted);
  const second = f.collector.collect();
  await f.collector.stop();
  assert.deepEqual(await second, { ok: false, code: "stopped" });
  assert(!JSON.stringify(f.logs).includes("PRIVATE"));
  assert.equal(f.errors.length, 1);
  assert.deepEqual(await f.collector.collect(), { ok: false, code: "stopped" });
});
