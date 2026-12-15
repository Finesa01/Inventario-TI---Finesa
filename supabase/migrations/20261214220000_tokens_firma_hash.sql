-- Token credentials are only kept by the recipient; migrate without invalidating existing links.
-- Built-in SHA-256 avoids requiring a new extension or rotating historical signing keys.
alter table public.tokens_firma rename column token to token_hash;
update public.tokens_firma set token_hash=encode(sha256(convert_to(token_hash,'UTF8')),'hex');
alter table public.tokens_firma add constraint tokens_firma_hash_format check (token_hash ~ '^[a-f0-9]{64}$');
comment on column public.tokens_firma.token_hash is 'SHA-256 del token aleatorio de 256 bits. Nunca contiene el enlace personal.';

create or replace function public.preparar_correo_acta(p_acta uuid,p_actor uuid,p_solicitud uuid,p_token text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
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
  insert into tokens_firma(acta_id,token_hash,expires_at,created_by) values(p_acta,encode(sha256(convert_to(p_token,'UTF8')),'hex'),exp,p_actor) returning id into t;
  insert into acta_correos(id,acta_id,token_id,actor_id,destinatario,snapshot,expires_at)
    values(p_solicitud,p_acta,t,p_actor,correo,s,exp) returning * into c;
  insert into auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'actas','SOLICITUD_CORREO',p_acta::text,'Aceptación solicitada a '||correo||' · Solicitud '||p_solicitud);
  return jsonb_build_object('nuevo',true,'envio',to_jsonb(c));
end $$;

create or replace function app_private.consultar_aceptacion_hash(p_hash text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.acta_correos; t public.tokens_firma; a public.actas;
begin
  perform app_private.exigir_servidor();
  select * into t from tokens_firma where token_hash=p_hash;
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
revoke all on function app_private.consultar_aceptacion_hash(text) from public,anon,authenticated,service_role;

create or replace function public.consultar_aceptacion(p_token text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform app_private.exigir_servidor();
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'Enlace inválido'; end if;
  return app_private.consultar_aceptacion_hash(encode(sha256(convert_to(p_token,'UTF8')),'hex'));
end $$;

create or replace function public.reservar_firma(p_acta uuid,p_actor uuid,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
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
    select * into t from public.tokens_firma where acta_id=p_acta and token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') for update;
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
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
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
  perform app_private.consultar_aceptacion_hash(t.token_hash);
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
