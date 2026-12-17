-- El ecosistema es estable aunque cambie la identidad de su administrador.
-- La transferencia de cuentas se realiza por SQL de confianza, en otra transacción.
-- Esta migración no reasigna datos, perfiles, autores, firmas ni eventos históricos.
-- Tanto el administrador como sus auxiliares requieren owner_id explícito.
create or replace function public.my_owner_id()
returns uuid language sql stable security definer set search_path=public,pg_temp as $$
  select case when not public.usuario_habilitado(auth.uid()) then null else (
    select r.owner_id from public.user_roles r
    where r.user_id=auth.uid() and r.role in ('admin','auxiliar')
    order by case when r.role='admin' then 0 else 1 end limit 1
  ) end
$$;

-- Conocer el ecosistema no confiere permisos para administrar sus cuentas.
alter policy "Ver roles propios o admin" on public.user_roles using (
  (select public.usuario_habilitado(auth.uid())) and (
    user_id=(select auth.uid()) or (
      (select public.has_role(auth.uid(),'admin')) and owner_id=(select public.my_owner_id())
    )
  )
);
alter policy "Ver permisos propios o admin" on public.user_permisos using (
  (select public.usuario_habilitado(auth.uid())) and (
    user_id=(select auth.uid()) or (
      (select public.has_role(auth.uid(),'admin')) and exists (
        select 1 from public.user_roles r where r.user_id=user_permisos.user_id
          and r.role='auxiliar' and r.owner_id=(select public.my_owner_id())
      )
    )
  )
);
alter policy "Admin crea catalogos" on public.catalogo_items with check (
  (select public.has_role(auth.uid(),'admin')) and (select public.is_active(auth.uid()))
  and owner_id=(select public.my_owner_id())
);
alter policy "Admin edita catalogos" on public.catalogo_items using (
  (select public.has_role(auth.uid(),'admin')) and (select public.is_active(auth.uid()))
  and owner_id=(select public.my_owner_id())
) with check (
  (select public.has_role(auth.uid(),'admin')) and (select public.is_active(auth.uid()))
  and owner_id=(select public.my_owner_id())
);
alter policy "Admin elimina catalogos" on public.catalogo_items using (
  (select public.has_role(auth.uid(),'admin')) and (select public.is_active(auth.uid()))
  and owner_id=(select public.my_owner_id())
);

create or replace function public.reemplazar_permisos_usuario(p_user uuid,p_permisos text[],p_actor uuid default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_permisos public.app_permiso[]; v_extras jsonb; v_owner uuid;
begin
  perform app_private.exigir_servidor();
  if not (public.has_role(p_actor,'admin') and public.is_active(p_actor)) then raise exception 'Solo administrador activo'; end if;
  select owner_id into v_owner from public.user_roles where user_id=p_actor and role='admin';
  if v_owner is null then raise exception 'El administrador no tiene un ecosistema configurado'; end if;
  perform 1 from public.user_roles where user_id=p_user and role='auxiliar' and owner_id=v_owner
    and not exists(select 1 from public.user_roles r where r.user_id=p_user and r.role='admin') for update;
  if not found then raise exception 'Auxiliar ajeno al ecosistema'; end if;
  v_permisos:=coalesce(p_permisos,'{}')::public.app_permiso[];
  delete from public.user_permisos where user_id=p_user;
  insert into public.user_permisos(user_id,permiso) select distinct p_user,x from unnest(v_permisos) x;
  select coalesce(jsonb_agg(x),'[]') into v_extras from unnest(coalesce(p_permisos,'{}')) x
    where x in ('reabastecimiento_gestionar','proveedores_editar','estadisticas_ver','catalogos_editar');
  update auth.users set raw_app_meta_data=coalesce(raw_app_meta_data,'{}'::jsonb)||jsonb_build_object('permisos_extra',v_extras) where id=p_user;
  insert into public.auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'usuarios','PERMISOS',p_user::text,'Permisos: '||coalesce(array_to_string(p_permisos,', '),'ninguno'));
end $$;

create or replace function app_private.actor_puede_firmar(p_acta uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from public.actas a join public.empleados em on em.id=a.empleado_id where a.id=p_acta and (
    (public.has_permiso(p_actor,'firmas_capturar') and exists(
      select 1 from public.user_roles r where r.user_id=p_actor and r.role in ('admin','auxiliar') and r.owner_id=a.owner_id))
    or (em.user_id=p_actor and em.activo and public.is_active(p_actor) and public.has_role(p_actor,'empleado') and not public.is_staff(p_actor))))
$$;

-- Solo cambia la comprobación del ecosistema; tokens, snapshots y reintentos
-- conservan el contrato de la aceptación por correo y la firma manual sigue bloqueada.
create or replace function public.preparar_correo_acta(p_acta uuid,p_actor uuid,p_solicitud uuid,p_token text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare a public.actas; c public.acta_correos; t uuid; s jsonb; correo text; exp timestamptz:=clock_timestamp()+interval '72 hours';
begin
  perform app_private.exigir_servidor();
  select * into a from actas where id=p_acta for update;
  if not found or not public.is_active(p_actor) or not exists(
    select 1 from user_roles where user_id=p_actor and role in ('admin','auxiliar') and owner_id=a.owner_id
  ) then raise exception 'Sin autorización'; end if;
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

-- Para evidencia antigua se conserva también el ecosistema del personal inactivo.
-- No se reescribe ningún evento y los snapshots siempre tienen precedencia.
create or replace function app_private.owner_evento_auditoria(p_tabla text,p_registro text,p_actor uuid,p_antes jsonb,p_despues jsonb)
returns uuid language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o text; rid uuid; result uuid;
begin
  o:=coalesce(p_despues->>'owner_id',p_antes->>'owner_id');
  if o ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return o::uuid; end if;
  if p_registro ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then rid:=p_registro::uuid; end if;
  if p_tabla='actas' then select owner_id into result from actas where id=rid;
  elsif p_tabla='equipos' then select owner_id into result from equipos where id=rid;
  elsif p_tabla='empleados' then select owner_id into result from empleados where id=rid;
  elsif p_tabla='acta_items' then
    o:=coalesce(p_despues->>'acta_id',p_antes->>'acta_id');
    if o ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select owner_id into result from actas where id=o::uuid;
    end if;
  end if;
  if result is not null then return result; end if;
  select owner_id into result from user_roles where user_id=p_actor and role in ('admin','auxiliar')
    order by case when role='admin' then 0 else 1 end limit 1;
  return result;
end $$;

create or replace function public.puede_ver_evento_auditoria(p_id bigint)
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare a public.auditoria; o uuid;
begin
  if not public.has_role(auth.uid(),'admin') or not public.is_active(auth.uid()) then return false; end if;
  select * into a from public.auditoria where id=p_id;
  if not found then return false; end if;
  o:=coalesce(a.owner_id,app_private.owner_evento_auditoria(a.tabla,a.registro_id,a.user_id,a.antes,a.despues));
  return coalesce(o=public.my_owner_id(),false);
end $$;
alter policy "Admin ve auditoria" on public.auditoria using (
  (select public.has_role(auth.uid(),'admin')) and (
    owner_id=(select public.my_owner_id()) or (owner_id is null and public.puede_ver_evento_auditoria(id))
  )
);
