-- Solicitudes privadas: ni los tokens ni los snapshots se exponen al navegador del personal.
create table public.acta_correos (
  id uuid primary key,
  acta_id uuid not null references public.actas(id),
  token_id uuid not null unique references public.tokens_firma(id),
  actor_id uuid not null,
  destinatario text not null,
  snapshot jsonb not null,
  estado text not null default 'preparando' check (estado in ('preparando','enviando','enviado','error','incierto','revocado','aceptado')),
  intentos integer not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  enviado_at timestamptz,
  aceptado_at timestamptz,
  invalidado_at timestamptz,
  pdf_path text,
  pdf_hash text,
  message_id text,
  error text,
  declaracion text,
  ip text,
  user_agent text
);
create index acta_correos_acta on public.acta_correos(acta_id,created_at desc);
alter table public.acta_correos enable row level security;
revoke all on public.acta_correos from public,anon,authenticated;
grant all on public.acta_correos to service_role;

create function app_private.auditar_correo_acta()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='UPDATE' and old.aceptado_at is not null then raise exception 'La evidencia de aceptación es inmutable'; end if;
  if tg_op='UPDATE' and (new.snapshot is distinct from old.snapshot or new.destinatario is distinct from old.destinatario
      or new.token_id is distinct from old.token_id or new.acta_id is distinct from old.acta_id or new.actor_id is distinct from old.actor_id) then
    raise exception 'La versión enviada es inmutable. Genere una nueva solicitud';
  end if;
  if tg_op='UPDATE' and new.estado is distinct from old.estado then
    insert into auditoria(user_id,tabla,accion,registro_id,detalle)
      values(case when new.estado='aceptado' then null else new.actor_id end,'actas','CORREO',new.acta_id::text,
        'Solicitud '||new.id||' · '||new.estado||' · '||new.destinatario);
  end if;
  return new;
end $$;
create trigger acta_correos_guard before update on public.acta_correos for each row execute function app_private.auditar_correo_acta();

create table app_private.acta_solicitudes (
  actor uuid not null, solicitud uuid not null, payload jsonb not null,
  acta_id uuid not null references public.actas(id), primary key(actor,solicitud)
);

create function public.correo_corporativo_valido(p_email text)
returns boolean language sql immutable set search_path=public as $$
  select coalesce(length(btrim(p_email)) <= 254 and btrim(p_email) ~* '^[a-z0-9!#$%&''*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&''*+/=?^_`{|}~-]+)*@finesa\.com\.co$', false)
$$;
revoke all on function public.correo_corporativo_valido(text) from public,anon;
grant execute on function public.correo_corporativo_valido(text) to authenticated,service_role;

create function app_private.exigir_correo_acta()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if not public.correo_corporativo_valido((select email from empleados where id=new.empleado_id)) then
    raise exception 'Configure un correo corporativo @finesa.com.co en la ficha del empleado antes de crear el acta';
  end if;
  return new;
end $$;
create trigger actas_z_correo before insert on public.actas for each row execute function app_private.exigir_correo_acta();

-- La misma clave devuelve el acta original incluso si se perdió la respuesta HTTP.
create function public.crear_acta_solicitud(p_solicitud uuid,p_payload jsonb)
returns uuid language plpgsql security definer set search_path=public as $$
declare r app_private.acta_solicitudes; v_id uuid;
begin
  if auth.uid() is null or not public.is_active(auth.uid()) then raise exception 'Sin autorización'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_solicitud::text,0));
  select * into r from app_private.acta_solicitudes where actor=auth.uid() and solicitud=p_solicitud;
  if found then
    if r.payload is distinct from p_payload then raise exception 'La solicitud ya se utilizó con otros datos'; end if;
    return r.acta_id;
  end if;
  if p_payload->>'modo'='contingencia' then
    v_id:=public.crear_prestamo_contingencia((p_payload->>'equipo')::uuid,(p_payload->>'contingencia')::uuid,
      p_payload->>'motivo',(p_payload->>'hasta')::date,(p_payload->>'proveedor')::uuid);
  else
    v_id:=public.crear_acta((p_payload->>'empleado')::uuid,(p_payload->>'tipo')::public.acta_tipo,
      p_payload->'items',p_payload->>'observaciones');
  end if;
  insert into app_private.acta_solicitudes values(auth.uid(),p_solicitud,p_payload,v_id);
  return v_id;
end $$;
revoke all on function public.crear_acta_solicitud(uuid,jsonb) from public,anon;
grant execute on function public.crear_acta_solicitud(uuid,jsonb) to authenticated;

-- No copiar secretos a la auditoría genérica de tokens.
drop trigger if exists audit_tokens on public.tokens_firma;
update public.tokens_firma set used_at=now() where used_at is null;

create function public.preparar_correo_acta(p_acta uuid,p_actor uuid,p_solicitud uuid,p_token text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.actas; c public.acta_correos; t uuid; s jsonb; correo text; exp timestamptz:=clock_timestamp()+interval '72 hours';
begin
  perform app_private.exigir_servidor();
  select * into a from actas where id=p_acta for update;
  if not found or not public.is_active(p_actor) or not (public.has_role(p_actor,'admin') and a.owner_id=p_actor
    or exists(select 1 from user_roles where user_id=p_actor and role='auxiliar' and owner_id=a.owner_id)) then raise exception 'Sin autorización'; end if;
  if not public.has_permiso(p_actor,'firmas_capturar') and not (a.tecnico_id=p_actor and exists(
    select 1 from app_private.acta_solicitudes where actor=p_actor and solicitud=p_solicitud and acta_id=p_acta)) then
    raise exception 'Sin permiso para enviar actas';
  end if;
  select * into c from acta_correos where id=p_solicitud;
  if found then
    if c.acta_id<>p_acta or c.actor_id<>p_actor then raise exception 'Solicitud inválida'; end if;
    return jsonb_build_object('nuevo',false,'envio',to_jsonb(c));
  end if;
  perform app_private.validar_firma(p_acta);
  if exists(select 1 from app_private.firma_reservas where acta_id=p_acta and estado='reservada' and expires_at>clock_timestamp()) then raise exception 'Aceptación en proceso'; end if;
  if exists(select 1 from acta_correos where acta_id=p_acta and estado in ('preparando','enviando') and created_at>clock_timestamp()-interval '3 minutes' and invalidado_at is null) then
    raise exception 'Envío en proceso. Espere antes de reenviar';
  end if;
  correo:=lower(btrim((select email from empleados where id=a.empleado_id)));
  if not public.correo_corporativo_valido(correo) then raise exception 'Configure un correo corporativo @finesa.com.co en la ficha del empleado antes de enviar el acta'; end if;
  if p_token !~ '^[a-f0-9]{64}$' then raise exception 'Token inválido'; end if;
  update acta_correos set estado='revocado',invalidado_at=clock_timestamp() where acta_id=p_acta and invalidado_at is null and aceptado_at is null;
  update tokens_firma set used_at=clock_timestamp() where acta_id=p_acta and used_at is null;
  s:=app_private.snapshot_acta(p_acta);
  insert into tokens_firma(acta_id,token,expires_at,created_by) values(p_acta,p_token,exp,p_actor) returning id into t;
  insert into acta_correos(id,acta_id,token_id,actor_id,destinatario,snapshot,expires_at)
    values(p_solicitud,p_acta,t,p_actor,correo,s,exp) returning * into c;
  insert into auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'actas','SOLICITUD_CORREO',p_acta::text,'Aceptación solicitada a '||correo||' · Solicitud '||p_solicitud);
  return jsonb_build_object('nuevo',true,'envio',to_jsonb(c));
end $$;
revoke all on function public.preparar_correo_acta(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.preparar_correo_acta(uuid,uuid,uuid,text) to service_role;

create function public.consultar_aceptacion(p_token text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare c public.acta_correos; t public.tokens_firma; a public.actas;
begin
  perform app_private.exigir_servidor();
  select * into t from tokens_firma where token=p_token;
  select * into c from acta_correos where token_id=t.id;
  if c.id is null then raise exception 'Enlace inválido. Solicite un nuevo correo'; end if;
  select * into a from actas where id=c.acta_id;
  if c.estado='aceptado' and a.estado='firmada' then
    return jsonb_build_object('aceptada',true,'numero',a.numero,'acta_id',a.id);
  end if;
  if a.estado<>'pendiente' or t.used_at is not null or c.invalidado_at is not null then raise exception 'Enlace revocado o acta no pendiente. Solicite un nuevo correo'; end if;
  if c.expires_at<=clock_timestamp() then raise exception 'El enlace venció (72 horas). Solicite un nuevo correo'; end if;
  if c.estado not in ('enviado','incierto') or c.pdf_path is null or c.pdf_hash is null then raise exception 'El envío no está confirmado. Solicite un nuevo correo'; end if;
  if app_private.snapshot_acta(a.id) is distinct from c.snapshot then raise exception 'El acta o el destinatario cambiaron. Solicite un nuevo correo'; end if;
  return jsonb_build_object('aceptada',false,'envio',to_jsonb(c));
end $$;
revoke all on function public.consultar_aceptacion(text) from public,anon,authenticated;
grant execute on function public.consultar_aceptacion(text) to service_role;

-- Revocar también cuando un dato cambia y luego vuelve a su valor original.
create function app_private.invalidar_correos_acta()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='UPDATE' and to_jsonb(new) is not distinct from to_jsonb(old) then return new; end if;
  if tg_table_name='actas' and to_jsonb(new)->>'estado'='firmada' then return new; end if;
  update acta_correos c set invalidado_at=clock_timestamp(),estado='revocado'
  from actas a where c.acta_id=a.id and c.invalidado_at is null and c.aceptado_at is null
    and a.estado<>'firmada' and app_private.snapshot_acta(a.id) is distinct from c.snapshot and (
      (tg_table_name='actas' and a.id=coalesce(new.id,old.id)) or
      (tg_table_name='empleados' and a.empleado_id=coalesce(new.id,old.id)) or
      (tg_table_name='equipos' and exists(select 1 from acta_items where acta_id=a.id and equipo_id=coalesce(new.id,old.id))) or
      (tg_table_name='acta_items' and a.id=coalesce((to_jsonb(new)->>'acta_id')::uuid,(to_jsonb(old)->>'acta_id')::uuid)) or
      (tg_table_name='catalogo_items' and a.owner_id=coalesce((to_jsonb(new)->>'owner_id')::uuid,(to_jsonb(old)->>'owner_id')::uuid))
    );
  return coalesce(new,old);
end $$;
create trigger actas_correo_invalidar after update on actas for each row execute function app_private.invalidar_correos_acta();
create trigger empleados_correo_invalidar after update on empleados for each row execute function app_private.invalidar_correos_acta();
create trigger equipos_correo_invalidar after update on equipos for each row execute function app_private.invalidar_correos_acta();
create trigger items_correo_invalidar after insert or update or delete on acta_items for each row execute function app_private.invalidar_correos_acta();
create trigger catalogo_correo_invalidar after update on catalogo_items for each row execute function app_private.invalidar_correos_acta();

revoke execute on all functions in schema app_private from public,anon,authenticated;

create or replace function public.reservar_firma(p_acta uuid,p_actor uuid,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.actas; r app_private.firma_reservas; t public.tokens_firma; s jsonb; lease uuid:=gen_random_uuid(); ts timestamptz:=clock_timestamp();
begin
  perform app_private.exigir_servidor();
  select * into a from public.actas where id=p_acta for update;
  if not found then raise exception 'Acta no encontrada'; end if;
  if p_actor is not null then raise exception 'La firma del empleado requiere aceptación desde su correo corporativo'; end if;
  perform public.consultar_aceptacion(p_token);
  if p_actor is not null then
    if not app_private.actor_puede_firmar(p_acta,p_actor) then raise exception 'Sin autorización para firmar'; end if;
  else
    select * into t from public.tokens_firma where acta_id=p_acta and token=p_token for update;
    if not found then raise exception 'Enlace inválido'; end if;
    if a.estado<>'firmada' and (t.used_at is not null or least(t.expires_at,t.created_at+interval '72 hours')<=ts) then
      raise exception 'Enlace usado o vencido';
    end if;
    if a.estado='firmada' and not exists(select 1 from app_private.firma_reservas where acta_id=p_acta and token_id=t.id and estado='confirmada') then
      raise exception 'El enlace no corresponde a la firma confirmada';
    end if;
  end if;
  if a.estado='firmada' then return jsonb_build_object('ya_firmada',true,'numero',a.numero,'pdfHash',a.pdf_hash); end if;
  perform app_private.validar_firma(p_acta);
  select * into r from app_private.firma_reservas where acta_id=p_acta;
  if found and r.estado='reservada' and r.expires_at>ts then raise exception 'Firma en proceso; intente de nuevo'; end if;
  s:=app_private.snapshot_acta(p_acta);
  insert into app_private.firma_reservas values(p_acta,lease,p_actor,t.id,s,ts,ts+interval '5 minutes','reservada')
    on conflict(acta_id) do update set lease_id=excluded.lease_id,actor_id=excluded.actor_id,token_id=excluded.token_id,
      snapshot=excluded.snapshot,firmado_at=excluded.firmado_at,expires_at=excluded.expires_at,estado='reservada';
  return jsonb_build_object('lease_id',lease,'acta_id',p_acta,'firmado_at',ts,'snapshot',s,'ya_firmada',false);
end $$;

create or replace function public.confirmar_firma(p_acta uuid,p_lease uuid,p_actor uuid,p_firma_path text,p_pdf_path text,
  p_pdf_hash text,p_medio text,p_ip text,p_user_agent text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.actas; r app_private.firma_reservas; t public.tokens_firma;
begin
  perform app_private.exigir_servidor();
  select * into a from public.actas where id=p_acta for update;
  select * into r from app_private.firma_reservas where acta_id=p_acta and lease_id=p_lease for update;
  if not found or r.actor_id is distinct from p_actor then raise exception 'Reserva de firma inválida'; end if;
  if r.estado='confirmada' and a.estado='firmada' then
    if a.firma_path is distinct from p_firma_path or a.pdf_path is distinct from p_pdf_path or a.pdf_hash is distinct from p_pdf_hash then
      raise exception 'El reintento difiere de la firma confirmada';
    end if;
    return jsonb_build_object('ok',true,'numero',a.numero,'pdfHash',a.pdf_hash,'ya_firmada',true);
  end if;
  if r.estado<>'reservada' or r.expires_at<=clock_timestamp() then raise exception 'Reserva de firma vencida'; end if;
  if p_firma_path is not null or p_medio is distinct from 'aceptación por correo corporativo' or p_pdf_path is distinct from (p_acta||'/'||p_lease||'/acta.pdf')
    or p_pdf_hash is null or p_pdf_hash !~ '^[a-f0-9]{64}$' then raise exception 'Rutas o hash de firma inválidos'; end if;
  if p_actor is not null and not app_private.actor_puede_firmar(p_acta,p_actor) then raise exception 'Sin autorización para firmar'; end if;
  if r.token_id is not null then
    select * into t from public.tokens_firma where id=r.token_id for update;
    if not found or t.used_at is not null or least(t.expires_at,t.created_at+interval '72 hours')<=clock_timestamp() then raise exception 'Enlace usado o vencido'; end if;
  end if;
  if r.token_id is null or p_actor is not null then raise exception 'Se requiere aceptación por correo'; end if;
  perform public.consultar_aceptacion(t.token);
  if r.snapshot is distinct from (select snapshot from acta_correos where token_id=r.token_id) then raise exception 'El documento difiere de la versión enviada'; end if;
  perform app_private.validar_firma(p_acta);
  -- También bloquea los nombres referenciados por el snapshot hasta el commit.
  perform 1 from public.catalogo_items where owner_id=a.owner_id order by id for share;
  if app_private.snapshot_acta(p_acta) is distinct from r.snapshot then raise exception 'El acta o sus equipos cambiaron durante la firma; vuelva a intentarlo'; end if;
  update public.actas set estado='firmada',firmado_at=r.firmado_at,firma_path=p_firma_path,pdf_path=p_pdf_path,pdf_hash=p_pdf_hash,
    firma_medio=p_medio,firma_ip=p_ip,firma_user_agent=left(p_user_agent,400) where id=p_acta;
  update public.tokens_firma set used_at=clock_timestamp() where acta_id=p_acta and used_at is null;
  update acta_correos set estado='aceptado',aceptado_at=r.firmado_at,
    declaracion='He revisado el acta y acepto su contenido. Al confirmar, registro mi aceptación como firma del acta.',
    ip=p_ip,user_agent=left(p_user_agent,400) where token_id=r.token_id;
  update app_private.firma_reservas set estado='confirmada' where acta_id=p_acta;
  insert into public.auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'actas','FIRMA',p_acta::text,'Firma confirmada: '||p_medio||' · SHA-256 '||p_pdf_hash);
  return jsonb_build_object('ok',true,'numero',a.numero,'pdfHash',p_pdf_hash,'ya_firmada',false);
end $$;
