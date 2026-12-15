-- Health-only snapshot for the server OTLP sampler. No business rows, SQL text,
-- identifiers of relations/users/sessions, addresses or database names leave SQL.
create or replace function public.telemetry_database_snapshot()
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set statement_timeout = '2s'
set lock_timeout = '500ms'
as $$
declare
  database_oid oid;
  database_stats pg_catalog.pg_stat_database%rowtype;
  counts_enabled boolean := pg_catalog.current_setting('track_counts') = 'on';
  io_enabled boolean := pg_catalog.current_setting('track_io_timing') = 'on';
  activity_available boolean;
  connection_stats record;
  table_stats record;
  lock_stats record;
  size_bytes bigint;
begin
  -- A JWT claim alone is insufficient. PostgREST must also have selected the
  -- service database role. SECURITY DEFINER changes current_user, not SET ROLE.
  if auth.role() is distinct from 'service_role'
    or (pg_catalog.current_setting('role', true) is distinct from 'service_role'
      and session_user is distinct from 'service_role') then
    raise exception 'Operación exclusiva del servidor' using errcode = '42501';
  end if;

  select d.oid into strict database_oid
    from pg_catalog.pg_database d
    where d.datname = pg_catalog.current_database();
  select d.* into database_stats
    from pg_catalog.pg_stat_database d where d.datid = database_oid;

  -- Do not grant broad statistics privileges to service_role. If the migration
  -- owner cannot read other sessions, report unavailable state metrics honestly.
  activity_available := pg_catalog.current_setting('track_activities') = 'on'
    and (pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE')
      or exists(select 1 from pg_catalog.pg_roles r
        where r.rolname = current_user and r.rolsuper));
  select
    count(*) as total,
    count(*) filter (where a.state = 'active') as active,
    count(*) filter (where a.state = 'idle') as idle,
    count(*) filter (where a.state = 'idle in transaction') as idle_in_transaction,
    count(*) filter (where a.state = 'idle in transaction (aborted)') as idle_in_transaction_aborted,
    count(*) filter (where a.state = 'active' and a.wait_event_type is not null) as waiting,
    count(*) filter (where a.state is null or a.state not in
      ('active','idle','idle in transaction','idle in transaction (aborted)')) as unknown
    into connection_stats
    from pg_catalog.pg_stat_activity a where a.datid = database_oid;

  select count(*) as total, coalesce(sum(t.n_live_tup),0) as live_tuples,
    coalesce(sum(t.n_dead_tup),0) as dead_tuples
    into table_stats from pg_catalog.pg_stat_user_tables t;

  -- Include transaction locks attributable to sessions in this database. Shared
  -- objects and prepared transaction locks that cannot be attributed are omitted.
  select count(*) filter (where l.granted) as granted,
    count(*) filter (where not l.granted) as waiting
    into lock_stats from pg_catalog.pg_locks l
    where l.database = database_oid or (l.database is null and exists(
      select 1 from pg_catalog.pg_stat_activity a
      where a.pid = l.pid and a.datid = database_oid));

  begin
    size_bytes := pg_catalog.pg_database_size(database_oid);
  exception when insufficient_privilege or feature_not_supported then
    size_bytes := null;
  end;

  return pg_catalog.jsonb_build_object(
    'schema_version', 1,
    'sampled_at_unix_seconds', extract(epoch from pg_catalog.clock_timestamp()),
    'stats_reset_unix_seconds', case when counts_enabled
      then extract(epoch from database_stats.stats_reset) end,
    'track_counts_enabled', case when counts_enabled then 1 else 0 end,
    'io_timing_enabled', case when io_enabled then 1 else 0 end,
    'activity_stats_available', case when activity_available then 1 else 0 end,
    'connections_total', connection_stats.total,
    'connections_active', case when activity_available then connection_stats.active end,
    'connections_idle', case when activity_available then connection_stats.idle end,
    'connections_idle_in_transaction', case when activity_available then connection_stats.idle_in_transaction end,
    'connections_idle_in_transaction_aborted', case when activity_available then connection_stats.idle_in_transaction_aborted end,
    'connections_waiting', case when activity_available then connection_stats.waiting end,
    'connections_unknown', case when activity_available then connection_stats.unknown end,
    'connections_max', pg_catalog.current_setting('max_connections')::bigint,
    'transactions_committed_total', case when counts_enabled then database_stats.xact_commit end,
    'transactions_rolled_back_total', case when counts_enabled then database_stats.xact_rollback end,
    'deadlocks_total', case when counts_enabled then database_stats.deadlocks end,
    'blocks_read_total', case when counts_enabled then database_stats.blks_read end,
    'blocks_hit_total', case when counts_enabled then database_stats.blks_hit end,
    'block_read_time_seconds_total', case when counts_enabled and io_enabled then database_stats.blk_read_time / 1000.0 end,
    'block_write_time_seconds_total', case when counts_enabled and io_enabled then database_stats.blk_write_time / 1000.0 end,
    'cache_hit_ratio', case when counts_enabled then database_stats.blks_hit::numeric
      / nullif(database_stats.blks_hit::numeric + database_stats.blks_read::numeric,0) end,
    'database_size_bytes', size_bytes,
    'tuples_returned_total', case when counts_enabled then database_stats.tup_returned end,
    'tuples_fetched_total', case when counts_enabled then database_stats.tup_fetched end,
    'tuples_inserted_total', case when counts_enabled then database_stats.tup_inserted end,
    'tuples_updated_total', case when counts_enabled then database_stats.tup_updated end,
    'tuples_deleted_total', case when counts_enabled then database_stats.tup_deleted end,
    'tables_total', table_stats.total,
    'tables_live_tuples_estimate', case when counts_enabled then table_stats.live_tuples end,
    'tables_dead_tuples_estimate', case when counts_enabled then table_stats.dead_tuples end,
    'locks_granted', lock_stats.granted,
    'locks_waiting', lock_stats.waiting
  );
end;
$$;

revoke all on function public.telemetry_database_snapshot() from public, anon, authenticated, service_role;
grant execute on function public.telemetry_database_snapshot() to service_role;
comment on function public.telemetry_database_snapshot() is
  'Version 1: numeric health aggregates for current_database only. Server role only. No SQL, personal data or relation identifiers. Null means unavailable; table tuples are estimates.';
