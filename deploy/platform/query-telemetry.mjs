import { sanitizePostgresQuery } from "./query-sanitizer.mjs";
import { queryIdentifiers } from "./query-identifiers.mjs";

const attributes = { "db.system": "postgresql", "db.system.name": "postgresql" };
const numericFields = [
  "calls",
  "total_exec_time_ms",
  "mean_exec_time_ms",
  "max_exec_time_ms",
  "rows",
];
const snapshotKeys = [
  "schema_version",
  "available",
  "sampled_at_unix_seconds",
  "stats_reset_unix_seconds",
  "queries",
];
const queryKeys = ["query_id", "query_text", ...numericFields, "stats_since_unix_seconds"];
const exactKeys = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function validateSnapshot(value) {
  if (
    !exactKeys(value, snapshotKeys) ||
    value.schema_version !== 1 ||
    typeof value.available !== "boolean" ||
    !finite(value.sampled_at_unix_seconds) ||
    !(value.stats_reset_unix_seconds === null || finite(value.stats_reset_unix_seconds)) ||
    !Array.isArray(value.queries) ||
    value.queries.length > 20 ||
    (!value.available && value.queries.length)
  )
    throw new Error("invalid_response");
  const seen = new Set();
  for (const query of value.queries) {
    if (
      !exactKeys(query, queryKeys) ||
      typeof query.query_id !== "string" ||
      !/^-?[0-9]{1,19}$/.test(query.query_id) ||
      seen.has(query.query_id) ||
      typeof query.query_text !== "string" ||
      Buffer.byteLength(query.query_text, "utf8") > 16384 ||
      !numericFields.every((key) => finite(query[key])) ||
      !(query.stats_since_unix_seconds === null || finite(query.stats_since_unix_seconds))
    )
      throw new Error("invalid_response");
    seen.add(query.query_id);
  }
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
      if (size > 512 * 1024) throw new Error("invalid_response");
      chunks.push(value);
    }
    return validateSnapshot(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Poll accumulated statement statistics, never invent per-execution spans or export raw SQL. */
export function createQueryTelemetry({
  env = process.env,
  meter,
  logger,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  intervalMillis = 30000,
  timeoutMillis = 2000,
  autoStart = true,
}) {
  let target;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const base = new URL(env.SUPABASE_URL);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !key
    )
      throw new Error();
    target = new URL(
      `${base.pathname.replace(/\/$/, "")}/rest/v1/rpc/telemetry_query_snapshot`,
      base.origin,
    );
  } catch {
    /* Bounded configuration failure; no URL or credentials in logs. */
  }
  let snapshot;
  let collectedAt;
  let inFlight;
  let controller;
  let closed = false;
  let lastWarning = -Infinity;
  let lastLogged = new Map();
  const fresh = () => snapshot && now() - collectedAt < intervalMillis * 2;
  const gauge = (name, unit, observe) =>
    meter.createObservableGauge(`finesa.postgresql.query.${name}`, { unit }).addCallback(observe);
  gauge("collection.success", "1", (result) =>
    result.observe(fresh() && snapshot.available ? 1 : 0, attributes),
  );
  gauge("visible", "{query}", (result) => {
    if (fresh()) result.observe(snapshot.queries.length, attributes);
  });
  gauge("omitted", "{query}", (result) => {
    if (fresh()) result.observe(snapshot.omitted, attributes);
  });
  gauge("sample.timestamp", "s", (result) => {
    if (fresh()) result.observe(snapshot.sampled_at_unix_seconds, attributes);
  });
  gauge("stats.reset.time", "s", (result) => {
    if (fresh() && snapshot.stats_reset_unix_seconds !== null)
      result.observe(snapshot.stats_reset_unix_seconds, attributes);
  });
  for (const [name, unit, field, scale] of [
    ["calls", "{call}", "calls", 1],
    ["execution.time", "s", "total_exec_time_ms", 1000],
    ["execution.mean", "s", "mean_exec_time_ms", 1000],
    ["execution.max", "s", "max_exec_time_ms", 1000],
    ["rows", "{row}", "rows", 1],
  ]) {
    gauge(name, unit, (result) => {
      if (fresh() && snapshot.available)
        for (const query of snapshot.queries)
          result.observe(query[field] / scale, { ...attributes, "db.query.id": query.query_id });
    });
  }
  const errors = meter.createCounter("finesa.postgresql.query.collection.errors", {
    unit: "{error}",
  });
  function emit(body, extra, failed = false) {
    try {
      logger?.emit({
        body,
        attributes: { ...attributes, ...extra },
        severityNumber: failed ? 13 : 9,
        severityText: failed ? "WARN" : "INFO",
      });
    } catch {
      /* Telemetry must not interrupt application work. */
    }
  }
  async function run() {
    controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMillis);
    try {
      if (!target) throw new Error("configuration");
      const response = await fetchImpl(target, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      const raw = await readSnapshot(response);
      if (closed) return { ok: false, code: "stopped" };
      // Raw SQL is transient and never cached, logged, used as a metric label or returned.
      const queries = [];
      for (const item of raw.queries) {
        const text = sanitizePostgresQuery(item.query_text, {
          allowedIdentifiers: queryIdentifiers,
        });
        if (text) queries.push({ ...item, query_text: text });
      }
      const next = { ...raw, queries, omitted: raw.queries.length - queries.length };
      const reset = snapshot && snapshot.stats_reset_unix_seconds !== next.stats_reset_unix_seconds;
      if (reset) lastLogged.clear();
      const current = new Map();
      for (const query of queries) {
        const fingerprint = `${query.calls}:${query.total_exec_time_ms}:${query.stats_since_unix_seconds}`;
        current.set(query.query_id, fingerprint);
        if (lastLogged.get(query.query_id) !== fingerprint)
          emit("db.postgresql.query.summary", {
            "db.query.id": query.query_id,
            "db.query.text": query.query_text,
            "db.statement": query.query_text,
            "finesa.db.source": "pg_stat_statements",
            "finesa.db.aggregation": "cumulative",
            "finesa.db.calls": query.calls,
            "finesa.db.execution.total_ms": query.total_exec_time_ms,
            "finesa.db.execution.mean_ms": query.mean_exec_time_ms,
            "finesa.db.execution.max_ms": query.max_exec_time_ms,
            "finesa.db.rows": query.rows,
            "finesa.db.sampled_at": raw.sampled_at_unix_seconds,
            ...(query.stats_since_unix_seconds === null
              ? {}
              : { "finesa.db.stats_since": query.stats_since_unix_seconds }),
            ...(raw.stats_reset_unix_seconds === null
              ? {}
              : { "finesa.db.stats_reset": raw.stats_reset_unix_seconds }),
          });
      }
      lastLogged = current;
      snapshot = next;
      collectedAt = now();
      if (!raw.available && now() - lastWarning >= 60000) {
        lastWarning = now();
        emit("db.postgresql.query.unavailable", { "error.type": "statistics_unavailable" }, true);
      }
      return { ok: raw.available, queries: queries.length, omitted: next.omitted };
    } catch (error) {
      snapshot = undefined;
      if (closed) return { ok: false, code: "stopped" };
      const code = controller.signal.aborted
        ? "timeout"
        : ["configuration", "rpc_unavailable", "permission_denied", "invalid_response"].includes(
              error?.message,
            )
          ? error.message
          : "request_failed";
      errors.add(1, { ...attributes, "error.type": code });
      if (now() - lastWarning >= 60000) {
        lastWarning = now();
        emit("db.postgresql.query.collection.error", { "error.type": code }, true);
      }
      return { ok: false, code };
    } finally {
      clearTimeout(timeout);
      controller = undefined;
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
  let timer;
  if (autoStart) {
    void collect();
    timer = setInterval(() => {
      void collect();
    }, intervalMillis);
    timer.unref?.();
  }
  return {
    collect,
    async stop() {
      closed = true;
      clearInterval(timer);
      controller?.abort();
      await inFlight;
      snapshot = undefined;
      lastLogged.clear();
    },
  };
}
