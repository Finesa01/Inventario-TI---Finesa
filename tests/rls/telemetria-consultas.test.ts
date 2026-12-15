import fs from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pg_stat_statements } from "@electric-sql/pglite/contrib/pg_stat_statements";
import { withServiceRole } from "../helpers/pglite";

const RPC = "public.telemetry_query_snapshot()";
const migration = fs.readFileSync(
  new URL(
    "../../supabase/migrations/20261215200000_telemetria_consultas_postgresql.sql",
    import.meta.url,
  ),
  "utf8",
);
type Snapshot = {
  schema_version: number;
  available: boolean;
  sampled_at_unix_seconds: number;
  stats_reset_unix_seconds: number | null;
  queries: {
    query_id: string;
    query_text: string;
    calls: number;
    total_exec_time_ms: number;
    mean_exec_time_ms: number;
    max_exec_time_ms: number;
    rows: number;
    stats_since_unix_seconds: number | null;
  }[];
};
let db: PGlite;

const snapshot = async () =>
  (await db.query<{ value: Snapshot }>(`select ${RPC} as value`)).rows[0]!.value;

async function denied() {
  await db.exec("savepoint forbidden_query_snapshot");
  try {
    await expect(snapshot()).rejects.toMatchObject({ code: "42501" });
  } finally {
    await db.exec("rollback to forbidden_query_snapshot");
  }
}

beforeAll(async () => {
  // A real, isolated extension and synthetic objects: never query a local or
  // production inventory. PGlite preloads its bundled pg_stat_statements.
  db = new PGlite({ extensions: { pg_stat_statements } });
  await db.exec(`
    create role authenticated;
    create role anon;
    create role service_role;
    create role authenticator;
    create schema auth;
    create function auth.role() returns text language sql stable as $$
      select current_setting('request.jwt.claim.role', true);
    $$;
    grant usage on schema auth to authenticated, service_role, anon;
    create schema extensions;
    create extension pg_stat_statements with schema extensions;
    create table public.telemetry_query_fixture(id integer, label text);
    insert into public.telemetry_query_fixture values(1, 'SYNTHETIC_ONLY');
    grant select on public.telemetry_query_fixture to authenticated, service_role, anon, authenticator;
  `);
  await db.exec(migration);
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

describe("Consultas PostgreSQL para el muestreador privado", () => {
  it("solo concede EXECUTE al servidor sin conceder roles amplios", async () => {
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

  it("requiere tanto el contexto JWT como el rol SQL del servidor", async () => {
    await withServiceRole(db, async () => {
      await db.exec("set request.jwt.claim.role='authenticated'");
      await denied();
    });
    await db.exec("set request.jwt.claim.role='service_role'");
    await denied();
    await db.exec(`
      grant execute on function ${RPC} to authenticated;
      set role authenticated;
    `);
    await denied();
  });

  it("usa definer, search_path cerrado y límites sin parámetros SQL", async () => {
    const result = await db.query<{ definer: boolean; config: string[]; args: number }>(`
      select p.prosecdef as definer, p.proconfig as config, p.pronargs as args
      from pg_catalog.pg_proc p where p.oid='${RPC}'::regprocedure
    `);
    expect(result.rows[0]).toEqual({
      definer: true,
      config: ["search_path=pg_catalog, pg_temp", "statement_timeout=2s", "lock_timeout=500ms"],
      args: 0,
    });
  });

  it("devuelve estadísticas reales normalizadas de roles de aplicación", async () => {
    await db.exec("set role authenticated");
    await db.query("select id from public.telemetry_query_fixture where label = 'SYNTHETIC_ONLY'");
    await db.query("select id from public.telemetry_query_fixture where label = 'OTHER_SYNTHETIC'");
    await db.exec("reset role");
    const data = await withServiceRole(db, snapshot);
    expect(Object.keys(data).sort()).toEqual(
      [
        "schema_version",
        "available",
        "sampled_at_unix_seconds",
        "stats_reset_unix_seconds",
        "queries",
      ].sort(),
    );
    expect(data.schema_version).toBe(1);
    expect(data.available).toBe(true);
    expect(data.sampled_at_unix_seconds).toBeGreaterThan(0);
    const query = data.queries.find((row) => row.query_text.includes("where label"));
    expect(query).toBeDefined();
    expect(query!.query_id).toMatch(/^-?\d+$/);
    expect(query!.calls).toBeGreaterThanOrEqual(2);
    expect(query!.rows).toBeGreaterThanOrEqual(1);
    expect(query!.query_text).toContain("$1");
    expect(query!.query_text).not.toContain("SYNTHETIC_ONLY");
    for (const key of ["total_exec_time_ms", "mean_exec_time_ms", "max_exec_time_ms"] as const) {
      expect(query![key]).toBeGreaterThanOrEqual(0);
    }
    expect(query!.stats_since_unix_seconds).toBeGreaterThan(0);
    expect(data.queries.every((row) => !row.query_text.includes("telemetry_query_snapshot"))).toBe(
      true,
    );
  });

  it("excluye roles ajenos, configuración, utility, consultas anidadas y texto excesivo", async () => {
    await db.exec(`
      create function public.telemetry_nested_fixture() returns integer language plpgsql as $$
        declare result integer;
        begin
          select max(id) into result from public.telemetry_query_fixture;
          return result;
        end;
      $$;
      set local pg_stat_statements.track = 'all';
    `);
    await db.exec("set role anon");
    await db.query("select label as anonymous_only from public.telemetry_query_fixture");
    await db.exec("reset role; set role authenticator");
    await db.query("select label as authenticator_only from public.telemetry_query_fixture");
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('application_name', 'synthetic_query_test', true)");
    await db.query("select label as password from public.telemetry_query_fixture");
    await db.query("select public.telemetry_nested_fixture()");
    await db.query(
      `select label /* ${"x".repeat(16_384)} */ as oversized_query from public.telemetry_query_fixture`,
    );
    await db.exec("reset role");
    const data = await withServiceRole(db, snapshot);
    expect(data.available).toBe(true);
    const encoded = JSON.stringify(data.queries);
    expect(encoded).not.toMatch(
      /anonymous_only|authenticator_only|set_config|password|oversized_query|SET ROLE/i,
    );
    expect(encoded).not.toContain("select max(id)");
    expect(data.queries.length).toBeLessThanOrEqual(20);
  });

  it("no reinicia estadísticas al consultarlas y agrega ambos roles sin duplicar query_id", async () => {
    await db.exec("set role authenticated");
    await db.query("select id, label from public.telemetry_query_fixture where id = 1");
    await db.exec("reset role; set role service_role");
    await db.query("select id, label from public.telemetry_query_fixture where id = 1");
    await db.exec("reset role");
    const first = await withServiceRole(db, snapshot);
    const second = await withServiceRole(db, snapshot);
    expect(new Set(first.queries.map((row) => row.query_id)).size).toBe(first.queries.length);
    const query = first.queries.find((row) => row.query_text.includes("select id, label"));
    expect(query!.calls).toBeGreaterThanOrEqual(2);
    expect(second.queries.find((row) => row.query_id === query!.query_id)!.calls).toBe(
      query!.calls,
    );
    expect(second.stats_reset_unix_seconds).toBe(first.stats_reset_unix_seconds);
  });

  it("informa indisponibilidad si falta la extensión o está apagada", async () => {
    await db.exec("set local pg_stat_statements.track = 'none'");
    let data = await withServiceRole(db, snapshot);
    expect(data.available).toBe(false);
    expect(data.queries).toEqual([]);
    await db.exec("set local pg_stat_statements.track = 'top'; drop extension pg_stat_statements");
    data = await withServiceRole(db, snapshot);
    expect(data.available).toBe(false);
    expect(data.stats_reset_unix_seconds).toBeNull();
    expect(data.queries).toEqual([]);
  });

  it("no presenta cobertura completa si el propietario carece de acceso a estadísticas", async () => {
    await db.exec(`
      create role telemetry_query_limited_owner noinherit;
      grant usage on schema auth to telemetry_query_limited_owner;
      grant create on schema public to telemetry_query_limited_owner;
      alter function ${RPC} owner to telemetry_query_limited_owner;
    `);
    const data = await withServiceRole(db, snapshot);
    expect(data.available).toBe(false);
    expect(data.queries).toEqual([]);
  });

  it("limita a 20 entradas ordenadas por tiempo acumulado y conserva wrappers PostgREST", async () => {
    await db.exec("set role authenticated");
    await db.query(`with pgrst_source as (select id from public.telemetry_query_fixture)
      select current_setting('response.headers', true), (select count(*) from pgrst_source)`);
    await db.exec("reset role");
    const wrapper = await withServiceRole(db, snapshot);
    expect(wrapper.queries.some((row) => row.query_text.includes("current_setting"))).toBe(true);

    await db.exec("set role authenticated");
    for (let terms = 1; terms <= 25; terms++) {
      await db.query(`select id ${"+ 1 ".repeat(terms)} from public.telemetry_query_fixture`);
    }
    await db.exec("reset role");
    const data = await withServiceRole(db, snapshot);
    expect(data.available).toBe(true);
    expect(data.queries).toHaveLength(20);
    expect(data.queries.map((row) => row.total_exec_time_ms)).toEqual(
      data.queries.map((row) => row.total_exec_time_ms).sort((a, b) => b - a),
    );
  });
});
