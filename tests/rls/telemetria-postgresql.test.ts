import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase, withServiceRole } from "../helpers/pglite";

type Snapshot = Record<string, number | null>;
const RPC = "public.telemetry_database_snapshot()";
const KEYS = [
  "schema_version",
  "sampled_at_unix_seconds",
  "stats_reset_unix_seconds",
  "track_counts_enabled",
  "io_timing_enabled",
  "activity_stats_available",
  "connections_total",
  "connections_active",
  "connections_idle",
  "connections_idle_in_transaction",
  "connections_idle_in_transaction_aborted",
  "connections_waiting",
  "connections_unknown",
  "connections_max",
  "transactions_committed_total",
  "transactions_rolled_back_total",
  "deadlocks_total",
  "blocks_read_total",
  "blocks_hit_total",
  "block_read_time_seconds_total",
  "block_write_time_seconds_total",
  "cache_hit_ratio",
  "database_size_bytes",
  "tuples_returned_total",
  "tuples_fetched_total",
  "tuples_inserted_total",
  "tuples_updated_total",
  "tuples_deleted_total",
  "tables_total",
  "tables_live_tuples_estimate",
  "tables_dead_tuples_estimate",
  "locks_granted",
  "locks_waiting",
];
const STATE_KEYS = [
  "connections_active",
  "connections_idle",
  "connections_idle_in_transaction",
  "connections_idle_in_transaction_aborted",
  "connections_waiting",
  "connections_unknown",
];
const CUMULATIVE_KEYS = [
  "stats_reset_unix_seconds",
  "transactions_committed_total",
  "transactions_rolled_back_total",
  "deadlocks_total",
  "blocks_read_total",
  "blocks_hit_total",
  "block_read_time_seconds_total",
  "block_write_time_seconds_total",
  "cache_hit_ratio",
  "tuples_returned_total",
  "tuples_fetched_total",
  "tuples_inserted_total",
  "tuples_updated_total",
  "tuples_deleted_total",
  "tables_live_tuples_estimate",
  "tables_dead_tuples_estimate",
];
let db: PGlite;

const snapshot = async () =>
  (await db.query<{ value: Snapshot }>(`select ${RPC} as value`)).rows[0]!.value;

async function denied() {
  await db.exec("savepoint forbidden_snapshot");
  try {
    await expect(snapshot()).rejects.toMatchObject({ code: "42501" });
  } finally {
    await db.exec("rollback to forbidden_snapshot");
  }
}

beforeAll(async () => {
  db = await createTestDatabase();
});
beforeEach(async () => {
  await db.exec("begin");
});
afterEach(async () => {
  await db.exec("rollback; reset role");
});
afterAll(async () => {
  await db?.close();
});

describe("Snapshot PostgreSQL exclusivo del servidor", () => {
  it("publica un contrato numérico estable sin nombres ni contenido de tablas", async () => {
    await db.exec(`
      create table public.telemetry_private_fixture(secret text);
      insert into public.telemetry_private_fixture values('DO_NOT_EXPORT_SYNTHETIC_CONTENT');
    `);
    const before = Date.now() / 1000;
    const data = await withServiceRole(db, snapshot);
    expect(Object.keys(data).sort()).toEqual([...KEYS].sort());
    expect(data.schema_version).toBe(1);
    for (const value of Object.values(data)) {
      expect(value === null || (typeof value === "number" && Number.isFinite(value))).toBe(true);
      if (value !== null) expect(value).toBeGreaterThanOrEqual(0);
    }
    expect(data.sampled_at_unix_seconds).toBeGreaterThanOrEqual(before);
    expect(data.sampled_at_unix_seconds).toBeLessThanOrEqual(Date.now() / 1000 + 1);
    expect(data.tables_total).toBeGreaterThan(0);
    expect(data.connections_max).toBeGreaterThan(0);
    if (data.cache_hit_ratio !== null) expect(data.cache_hit_ratio).toBeLessThanOrEqual(1);
    const encoded = JSON.stringify(data);
    expect(encoded).not.toMatch(/telemetry_private_fixture|DO_NOT_EXPORT_SYNTHETIC_CONTENT/);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThan(8192);
  });

  it("revoca ejecución de anon/authenticated y no concede roles amplios de monitorización", async () => {
    const result = await db.query<{
      service: boolean;
      anonymous: boolean;
      authenticated: boolean;
      monitor: boolean;
      all_stats: boolean;
    }>(`select
      has_function_privilege('service_role','${RPC}','execute') as service,
      has_function_privilege('anon','${RPC}','execute') as anonymous,
      has_function_privilege('authenticated','${RPC}','execute') as authenticated,
      pg_has_role('service_role','pg_monitor','member') as monitor,
      pg_has_role('service_role','pg_read_all_stats','member') as all_stats`);
    expect(result.rows).toEqual([
      { service: true, anonymous: false, authenticated: false, monitor: false, all_stats: false },
    ]);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}; set request.jwt.claim.role='service_role'`);
      await denied();
      await db.exec("reset role");
    }
  });

  it("exige el contexto de servidor además del permiso SQL", async () => {
    await withServiceRole(db, async () => {
      await db.exec("set request.jwt.claim.role='authenticated'");
      await denied();
    });
    // Incluso el propietario necesita el contexto SQL service_role para esta RPC.
    await db.exec("set request.jwt.claim.role='service_role'");
    await denied();
  });

  it("mantiene la barrera de rol SQL si se concediera EXECUTE por error", async () => {
    // Cambio de ACL exclusivo de esta transacción sintética; no modifica despliegues.
    await db.exec(`
      grant execute on function ${RPC} to authenticated;
      set role authenticated;
      set request.jwt.claim.role='service_role';
    `);
    await denied();
  });

  it("usa SECURITY DEFINER con catálogos y límites de tiempo explícitos", async () => {
    const result = await db.query<{ definer: boolean; config: string[]; args: number }>(`
      select p.prosecdef as definer, p.proconfig as config, p.pronargs as args
      from pg_catalog.pg_proc p where p.oid='${RPC}'::regprocedure
    `);
    expect(result.rows[0]?.definer).toBe(true);
    expect(result.rows[0]?.args).toBe(0);
    expect(result.rows[0]?.config).toEqual(
      expect.arrayContaining([
        "search_path=pg_catalog, pg_temp",
        "statement_timeout=2s",
        "lock_timeout=500ms",
      ]),
    );
  });

  it("representa tiempos I/O deshabilitados como null, sin inventar ceros", async () => {
    await db.exec("set local track_io_timing=off");
    const data = await withServiceRole(db, snapshot);
    expect(data.io_timing_enabled).toBe(0);
    expect(data.block_read_time_seconds_total).toBeNull();
    expect(data.block_write_time_seconds_total).toBeNull();
  });

  it("no publica contadores acumulados cuando track_counts está apagado", async () => {
    await db.exec("set local track_counts=off; set local track_io_timing=on");
    const data = await withServiceRole(db, snapshot);
    expect(data.track_counts_enabled).toBe(0);
    expect(data.io_timing_enabled).toBe(1);
    for (const key of CUMULATIVE_KEYS) expect(data[key], key).toBeNull();
    expect(data.tables_total).toBeGreaterThan(0);
    expect(typeof data.locks_granted).toBe("number");
  });

  it("no presenta estados de conexiones como completos con track_activities apagado", async () => {
    await db.exec("set local track_activities=off");
    const data = await withServiceRole(db, snapshot);
    expect(data.activity_stats_available).toBe(0);
    for (const key of STATE_KEYS) expect(data[key], key).toBeNull();
    expect(typeof data.connections_total).toBe("number");
  });

  it("devuelve estados null si el propietario no tiene visibilidad completa", async () => {
    await db.exec(`
      create role telemetry_limited_owner noinherit;
      grant usage on schema auth to telemetry_limited_owner;
      grant create on schema public to telemetry_limited_owner;
      alter function ${RPC} owner to telemetry_limited_owner;
      set local track_activities=on;
    `);
    const data = await withServiceRole(db, snapshot);
    expect(data.activity_stats_available).toBe(0);
    for (const key of STATE_KEYS) expect(data[key], key).toBeNull();
    expect(typeof data.connections_total).toBe("number");
    expect(typeof data.locks_granted).toBe("number");
  });
});
