-- Defense in depth: Storage checks MIME and byte size even for privileged clients.
-- Original objects and signed historical records are not rewritten.
-- Storage owns this table. PostgreSQL checks ownership even for ADD IF NOT EXISTS,
-- so avoid DDL entirely when the supported Storage schema already has the columns.
do $$
begin
  if not exists (select 1 from pg_attribute where attrelid='storage.buckets'::regclass
    and attname='allowed_mime_types' and not attisdropped) then
    alter table storage.buckets add column allowed_mime_types text[];
  end if;
  if not exists (select 1 from pg_attribute where attrelid='storage.buckets'::regclass
    and attname='file_size_limit' and not attisdropped) then
    alter table storage.buckets add column file_size_limit bigint;
  end if;
end $$;
update storage.buckets set allowed_mime_types=array['application/pdf','image/png','image/jpeg'],
  file_size_limit=10485760 where id='facturas';
update storage.buckets set allowed_mime_types=array['application/pdf','image/png'],
  file_size_limit=10485760 where id='actas';
update storage.buckets set allowed_mime_types=array['image/png'],
  file_size_limit=2000000 where id='firmas';
