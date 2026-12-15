// Only aggregate PostgreSQL statistics are accepted. Never export query text or row data.
const fields = {
  connections_total: ["connections", "{connection}", { state: "total" }],
  connections_active: ["connections", "{connection}", { state: "active" }],
  connections_idle: ["connections", "{connection}", { state: "idle" }],
  connections_idle_in_transaction: [
    "connections",
    "{connection}",
    { state: "idle_in_transaction" },
  ],
  connections_idle_in_transaction_aborted: [
    "connections",
    "{connection}",
    { state: "idle_in_transaction_aborted" },
  ],
  connections_waiting: ["connections", "{connection}", { state: "waiting" }],
  connections_unknown: ["connections", "{connection}", { state: "unknown" }],
  connections_max: ["connections.limit", "{connection}"],
  transactions_committed_total: ["transactions", "{transaction}", { state: "committed" }],
  transactions_rolled_back_total: ["transactions", "{transaction}", { state: "rolled_back" }],
  deadlocks_total: ["deadlocks", "{deadlock}"],
  blocks_read_total: ["blocks", "{block}", { operation: "read" }],
  blocks_hit_total: ["blocks", "{block}", { operation: "hit" }],
  block_read_time_seconds_total: ["io.time", "s", { operation: "read" }],
  block_write_time_seconds_total: ["io.time", "s", { operation: "write" }],
  cache_hit_ratio: ["cache.hit_ratio", "1"],
  database_size_bytes: ["database.size", "By"],
  tuples_returned_total: ["tuples", "{tuple}", { operation: "returned" }],
  tuples_fetched_total: ["tuples", "{tuple}", { operation: "fetched" }],
  tuples_inserted_total: ["tuples", "{tuple}", { operation: "inserted" }],
  tuples_updated_total: ["tuples", "{tuple}", { operation: "updated" }],
  tuples_deleted_total: ["tuples", "{tuple}", { operation: "deleted" }],
  tables_total: ["tables", "{table}"],
  tables_live_tuples_estimate: ["table.rows.estimate", "{row}", { state: "live" }],
  tables_dead_tuples_estimate: ["table.rows.estimate", "{row}", { state: "dead" }],
  locks_granted: ["locks", "{lock}", { state: "granted" }],
  locks_waiting: ["locks", "{lock}", { state: "waiting" }],
  track_counts_enabled: ["configuration", "1", { feature: "track_counts" }],
  io_timing_enabled: ["configuration", "1", { feature: "io_timing" }],
  activity_stats_available: ["configuration", "1", { feature: "activity_stats" }],
  stats_reset_unix_seconds: ["stats.reset.time", "s"],
  sampled_at_unix_seconds: ["sample.timestamp", "s"],
};
const attributes = { "db.system.name": "postgresql", "db.system": "postgresql" };
const expectedKeys = new Set(["schema_version", ...Object.keys(fields)]);

function validateSnapshot(value) {
  if (!value || Array.isArray(value) || typeof value !== "object" || value.schema_version !== 1)
    throw new Error("invalid_response");
  if (
    Object.keys(value).length !== expectedKeys.size ||
    Object.keys(value).some((key) => !expectedKeys.has(key))
  )
    throw new Error("invalid_response");
  for (const key of Object.keys(fields)) {
    const number = value[key];
    if (number !== null && (typeof number !== "number" || !Number.isFinite(number) || number < 0))
      throw new Error("invalid_response");
  }
  for (const key of ["track_counts_enabled", "io_timing_enabled", "activity_stats_available"])
    if (value[key] !== 0 && value[key] !== 1) throw new Error("invalid_response");
  if (value.cache_hit_ratio !== null && value.cache_hit_ratio > 1)
    throw new Error("invalid_response");
  if (value.sampled_at_unix_seconds === null) throw new Error("invalid_response");
  return value;
}

async function readSnapshot(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 404
        ? "rpc_unavailable"
        : [401, 403].includes(response.status)
          ? "permission_denied"
          : "request_failed",
    );
  }
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    await response.body?.cancel();
    throw new Error("invalid_response");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("invalid_response");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) throw new Error("invalid_response");
      chunks.push(value);
    }
    return validateSnapshot(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** No database password/driver/port: use the server's existing private Supabase connection. */
export function createDatabaseTelemetry({
  env = process.env,
  meter,
  logger,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  intervalMillis = 30_000,
  timeoutMillis = 2000,
  autoStart = true,
}) {
  let target;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const base = new URL(env.SUPABASE_URL);
    if (
      !["https:", "http:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !key
    )
      throw new Error("configuration");
    target = new URL(
      `${base.pathname.replace(/\/$/, "")}/rest/v1/rpc/telemetry_database_snapshot`,
      base.origin,
    );
  } catch {
    /* Failure is reported as a bounded generic status on collection. */
  }

  let snapshot;
  let collectedAt;
  let inFlight;
  let controller;
  let closed = false;
  let lastWarning = -Infinity;
  const fresh = () => snapshot && now() - collectedAt < intervalMillis * 2;
  const instruments = new Map();
  for (const [field, [name, unit, labels = {}]] of Object.entries(fields)) {
    if (!instruments.has(name)) {
      const gauge = meter.createObservableGauge(`finesa.postgresql.${name}`, { unit });
      instruments.set(name, gauge);
    }
    instruments.get(name).addCallback((result) => {
      if (fresh() && snapshot[field] !== null)
        result.observe(snapshot[field], { ...attributes, ...labels });
    });
  }
  meter
    .createObservableGauge("finesa.postgresql.collection.success", { unit: "1" })
    .addCallback((result) => result.observe(fresh() ? 1 : 0, attributes));
  meter
    .createObservableGauge("finesa.postgresql.sample.age", { unit: "s" })
    .addCallback((result) => {
      if (snapshot) result.observe(Math.max(0, now() - collectedAt) / 1000, attributes);
    });
  const errors = meter.createCounter("finesa.postgresql.collection.errors", { unit: "{error}" });

  function emit(body, severityNumber, extra = {}) {
    try {
      logger?.emit({
        body,
        severityNumber,
        severityText: severityNumber === 9 ? "INFO" : "WARN",
        attributes: { ...attributes, ...extra },
      });
    } catch {
      /* Observability does not affect the application. */
    }
  }
  async function run() {
    controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMillis);
    let code = "request_failed";
    try {
      if (!target) {
        code = "configuration";
        throw new Error(code);
      }
      const response = await fetchImpl(target, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      const value = await readSnapshot(response);
      if (closed) return { ok: false, code: "stopped" };
      snapshot = value;
      collectedAt = now();
      const extra = { "finesa.db.collection.status": "ok" };
      for (const field of [
        "connections_total",
        "database_size_bytes",
        "deadlocks_total",
        "locks_waiting",
      ])
        if (value[field] !== null) extra[`finesa.db.${field}`] = value[field];
      emit("db.postgresql.snapshot", 9, extra);
      return {
        ok: true,
        points: Object.keys(fields).filter((field) => value[field] !== null).length,
      };
    } catch (error) {
      if (closed) return { ok: false, code: "stopped" };
      snapshot = undefined; // Never present stale or unavailable data as a current zero.
      if (controller.signal.aborted) code = "timeout";
      else if (
        ["rpc_unavailable", "permission_denied", "invalid_response", "configuration"].includes(
          error?.message,
        )
      )
        code = error.message;
      try {
        errors.add(1, { ...attributes, "error.type": code });
      } catch {
        /* no-op */
      }
      if (now() - lastWarning >= 60_000) {
        lastWarning = now();
        emit("db.postgresql.collection.error", 13, { "error.type": code });
        console.warn(
          "[telemetria-db] No se obtuvieron estadísticas de PostgreSQL; revise migración, permisos y conexión interna.",
        );
      }
      return { ok: false, code };
    } finally {
      clearTimeout(timer);
    }
  }
  function collect() {
    if (closed) return Promise.resolve({ ok: false, code: "stopped" });
    if (!inFlight)
      inFlight = run().finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }
  const interval = autoStart
    ? setInterval(() => {
        void collect();
      }, intervalMillis)
    : undefined;
  interval?.unref();
  if (autoStart) void collect();
  return {
    collect,
    async stop() {
      closed = true;
      clearInterval(interval);
      controller?.abort();
      await inFlight;
    },
  };
}
