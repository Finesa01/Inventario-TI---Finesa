-- Read-only query-statistics bridge for the private OTLP sampler. The returned
-- text MUST be sanitized by the server before export: pg_stat_statements can
-- retain literals/comments despite its usual normalization. Never expose this
-- RPC through a browser-facing endpoint or log its raw response.
create or replace function public.telemetry_query_snapshot()
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set statement_timeout = '2s'
set lock_timeout = '500ms'
as $$
declare
  extension_schema text;
  database_oid oid;
  sampled_at numeric := extract(epoch from pg_catalog.clock_timestamp());
  reset_at numeric;
  queries jsonb := '[]'::jsonb;
  unavailable jsonb := pg_catalog.jsonb_build_object(
    'schema_version', 1, 'available', false,
    'sampled_at_unix_seconds', sampled_at,
    'stats_reset_unix_seconds', null, 'queries', '[]'::jsonb);
begin
  if auth.role() is distinct from 'service_role'
    or (pg_catalog.current_setting('role', true) is distinct from 'service_role'
      and session_user is distinct from 'service_role') then
    raise exception 'Operación exclusiva del servidor' using errcode = '42501';
  end if;

  select n.nspname into extension_schema
    from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pg_stat_statements';
  if extension_schema is null
    or pg_catalog.current_setting('pg_stat_statements.track', true) = 'none'
    or not (pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE')
      or exists(select 1 from pg_catalog.pg_roles r
        where r.rolname = current_user and r.rolsuper)) then
    return unavailable;
  end if;

  select d.oid into strict database_oid from pg_catalog.pg_database d
    where d.datname = pg_catalog.current_database();

  -- Only the installed extension's schema is interpolated, quoted as an SQL
  -- identifier. Values use EXECUTE USING; no argument accepts an SQL fragment.
  -- stats_since requires the pg_stat_statements version supplied with PG17.
  begin
    execute pg_catalog.format(
      'select extract(epoch from stats_reset) from %I.pg_stat_statements_info',
      extension_schema) into reset_at;

    execute pg_catalog.format($query$
      with selected as (
        select s.queryid, min(s.query) as query_text,
          sum(s.calls) as calls,
          sum(s.total_exec_time) as total_exec_time_ms,
          sum(s.total_exec_time) / nullif(sum(s.calls), 0) as mean_exec_time_ms,
          max(s.max_exec_time) as max_exec_time_ms,
          sum(s.rows) as rows,
          extract(epoch from min(s.stats_since)) as stats_since_unix_seconds
        from %I.pg_stat_statements s
        where s.dbid = $1 and s.toplevel and s.queryid is not null
          and s.userid in (select r.oid from pg_catalog.pg_roles r
            where r.rolname in ('authenticated', 'service_role'))
          and s.calls > 0 and s.query is not null
          and pg_catalog.octet_length(s.query) <= 16384
          and s.query ~* '^[[:space:]]*(select|with|insert|update|delete|merge)[[:space:]]'
          and s.query !~* '(telemetry_[a-z_]*snapshot|pg_stat_statements)'
          and s.query !~* '^[[:space:]]*select[[:space:]]+(pg_catalog[.])?set_config[[:space:]]*[(]'
          and s.query !~* '(password|passwd|authorization|access_token|refresh_token|jwt|secret)'
        group by s.queryid
        order by sum(s.total_exec_time) desc, s.queryid
        limit 20
      )
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'query_id', q.queryid::text, 'query_text', q.query_text,
        'calls', q.calls, 'total_exec_time_ms', q.total_exec_time_ms,
        'mean_exec_time_ms', q.mean_exec_time_ms,
        'max_exec_time_ms', q.max_exec_time_ms, 'rows', q.rows,
        'stats_since_unix_seconds', q.stats_since_unix_seconds)
        order by q.total_exec_time_ms desc, q.queryid), '[]'::jsonb)
      from selected q
    $query$, extension_schema) into queries using database_oid;
  exception
    -- No automatic CREATE EXTENSION, changes to tracking, grants or statistics
    -- resets. A platform without the supported extension reports unavailable.
    when undefined_table or undefined_column or undefined_function
      or insufficient_privilege or feature_not_supported
      or object_not_in_prerequisite_state then
      return unavailable;
  end;

  return pg_catalog.jsonb_build_object(
    'schema_version', 1, 'available', true,
    'sampled_at_unix_seconds', sampled_at,
    'stats_reset_unix_seconds', reset_at,
    'queries', queries);
end;
$$;

revoke all on function public.telemetry_query_snapshot() from public, anon, authenticated, service_role;
grant execute on function public.telemetry_query_snapshot() to service_role;
comment on function public.telemetry_query_snapshot() is
  'Private server sampler only: top 20 cumulative pg_stat_statements entries for the current database and application roles. Text requires server sanitization before export; no business rows returned. Never reset statistics.';
