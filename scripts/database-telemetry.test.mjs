import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createDatabaseTelemetry } from "../deploy/platform/database-telemetry.mjs";

const sample = {
  schema_version: 1,
  sampled_at_unix_seconds: 1797350400,
  stats_reset_unix_seconds: null,
  connections_total: 10,
  connections_active: 2,
  connections_idle: 8,
  connections_idle_in_transaction: 0,
  connections_idle_in_transaction_aborted: 0,
  connections_waiting: 0,
  connections_unknown: 0,
  connections_max: 100,
  transactions_committed_total: 1000,
  transactions_rolled_back_total: 2,
  deadlocks_total: 0,
  blocks_read_total: 100,
  blocks_hit_total: 9900,
  block_read_time_seconds_total: null,
  block_write_time_seconds_total: null,
  cache_hit_ratio: 0.99,
  database_size_bytes: 1048576,
  tuples_returned_total: 3000,
  tuples_fetched_total: 2000,
  tuples_inserted_total: 20,
  tuples_updated_total: 10,
  tuples_deleted_total: 1,
  tables_total: 25,
  tables_live_tuples_estimate: 200,
  tables_dead_tuples_estimate: 10,
  locks_granted: 20,
  locks_waiting: 0,
  track_counts_enabled: 1,
  io_timing_enabled: 0,
  activity_stats_available: 1,
};
function fixture(overrides = {}) {
  const callbacks = new Map();
  const logs = [];
  const counts = [];
  const collector = createDatabaseTelemetry({
    env: { SUPABASE_URL: "http://127.0.0.1:8000", SUPABASE_SERVICE_ROLE_KEY: "private-test-key" },
    autoStart: false,
    meter: {
      createObservableGauge(name) {
        const list = [];
        callbacks.set(name, list);
        return { addCallback: (fn) => list.push(fn) };
      },
      createCounter: (name) => ({
        add: (value, attributes) => counts.push({ name, value, attributes }),
      }),
    },
    logger: { emit: (record) => logs.push(record) },
    fetchImpl: async () => Response.json(sample),
    ...overrides,
  });
  function points() {
    const result = [];
    for (const [name, list] of callbacks)
      for (const callback of list)
        callback({ observe: (value, attributes) => result.push({ name, value, attributes }) });
    return result;
  }
  return { collector, points, logs, counts };
}

test("solo registra agregados validados, omite null y no exporta claves ni mensajes del backend", async (t) => {
  let fail = false;
  const f = fixture({
    fetchImpl: async (url, init) => {
      assert.equal(url.pathname, "/rest/v1/rpc/telemetry_database_snapshot");
      assert.equal(init.body, "{}");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, "Bearer private-test-key");
      return fail
        ? Response.json({ message: "private-db-detail" }, { status: 403 })
        : Response.json(sample);
    },
  });
  t.after(() => f.collector.stop());
  assert.equal((await f.collector.collect()).ok, true);
  assert(
    f
      .points()
      .some((point) => point.name === "finesa.postgresql.database.size" && point.value === 1048576),
  );
  assert(!f.points().some((point) => point.name === "finesa.postgresql.io.time"));
  assert.equal(f.logs[0].body, "db.postgresql.snapshot");
  fail = true;
  assert.deepEqual(await f.collector.collect(), { ok: false, code: "permission_denied" });
  assert.deepEqual(
    f
      .points()
      .filter((point) => point.name === "finesa.postgresql.collection.success")
      .map((point) => point.value),
    [0],
  );
  assert(!f.points().some((point) => point.name === "finesa.postgresql.database.size"));
  assert.doesNotMatch(
    JSON.stringify([f.logs, f.counts, f.points()]),
    /private-test-key|private-db-detail|Authorization|Bearer/,
  );
});

test("descarta muestras antiguas y rechaza contenido no numérico, campos nuevos o respuestas demasiado grandes", async (t) => {
  let clock = 1000;
  let value = sample;
  const f = fixture({ now: () => clock, fetchImpl: async () => Response.json(value) });
  t.after(() => f.collector.stop());
  await f.collector.collect();
  clock += 60001;
  assert(!f.points().some((point) => point.name === "finesa.postgresql.database.size"));
  for (const invalid of [
    { ...sample, database_size_bytes: "sensitive-row-value" },
    { ...sample, query: "private-query" },
    { ...sample, cache_hit_ratio: 2 },
    { ...sample, schema_version: 2 },
    { ...sample, query: "x".repeat(9000) },
  ]) {
    value = invalid;
    assert.equal((await f.collector.collect()).ok, false);
  }
  assert.doesNotMatch(
    JSON.stringify([f.logs, f.counts, f.points()]),
    /sensitive-row-value|private-query/,
  );
});

test("una petición lenta no se duplica y el timeout cancela la conexión", async (t) => {
  let requests = 0;
  let attempts = 0;
  const server = createServer(() => {
    requests++;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const f = fixture({
    env: {
      SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
      SUPABASE_SERVICE_ROLE_KEY: "test",
    },
    fetchImpl: (...args) => {
      attempts++;
      return fetch(...args);
    },
    timeoutMillis: 150,
  });
  t.after(() => f.collector.stop());
  const started = Date.now();
  const pending = f.collector.collect();
  assert.equal(f.collector.collect(), pending);
  assert.deepEqual(await pending, { ok: false, code: "timeout" });
  assert.equal(attempts, 1);
  // Under CPU contention the absolute deadline can expire before TCP connects.
  assert.ok(requests <= 1);
  assert(Date.now() - started < 2000);
});

test("no consulta sin configuración ni después del cierre; cerrar cancela la muestra pendiente", async () => {
  let calls = 0;
  const missing = fixture({
    env: {},
    fetchImpl: async () => {
      calls++;
      return Response.json(sample);
    },
  });
  assert.deepEqual(await missing.collector.collect(), { ok: false, code: "configuration" });
  assert.equal(calls, 0);
  await missing.collector.stop();
  assert.deepEqual(await missing.collector.collect(), { ok: false, code: "stopped" });
  const pending = fixture({
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("private-abort-detail")), {
          once: true,
        });
      }),
  });
  const task = pending.collector.collect();
  await pending.collector.stop();
  assert.deepEqual(await task, { ok: false, code: "stopped" });
  assert.deepEqual(pending.logs, []);
});
