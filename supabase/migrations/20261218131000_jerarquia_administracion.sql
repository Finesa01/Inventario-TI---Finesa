-- Gobierno de cuentas separado de la operación. No promueve ninguna identidad,
-- ni altera documentos, firmas, propietarios o eventos ya registrados.
do $$ begin
  if exists(select 1 from public.user_roles group by user_id having count(*)>1) then
    raise exception 'PRECHECK_ROLES: existen identidades con varios roles. Resolver explícitamente antes de migrar.';
  end if;
end $$;
drop index public.user_roles_un_solo_admin;
create unique index user_roles_un_solo_superadmin on public.user_roles(role) where role='superadmin';
create unique index user_roles_un_rol_por_usuario on public.user_roles(user_id);

create or replace function public.user_roles_guard_admin()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if tg_op<>'DELETE' and new.role in ('admin','superadmin') and auth.uid() is not null then
    raise exception 'El rol de Administrador solo se asigna directamente en la base de datos o mediante su operación de gobierno autorizada.';
  end if;
  if ((tg_op<>'INSERT' and old.role='superadmin') or (tg_op<>'DELETE' and new.role='superadmin'))
    and coalesce(current_setting('role',true),'none') in ('authenticated','anon','service_role') then
    raise exception 'La identidad superadministradora solo se modifica mediante SQL de confianza';
  end if;
  -- Una escritura directa del cliente de servicio no sustituye la RPC de gobierno.
  -- Dentro de registrar_administrador SECURITY DEFINER el invocador es su dueño.
  if tg_op<>'DELETE' and new.role='admin' and current_user in ('authenticated','anon','service_role') then
    raise exception 'El administrador solo se registra mediante su operación de gobierno autorizada';
  end if;
  if tg_op='DELETE' then return old; end if;
  if new.role='superadmin' and new.owner_id is null then raise exception 'El superadministrador requiere un ecosistema explícito'; end if;
  if exists(select 1 from public.user_roles where user_id=new.user_id and id<>new.id) then
    raise exception 'Una identidad solo puede tener un rol';
  end if;
  if new.role in ('superadmin','admin','auxiliar') and exists(select 1 from public.empleados where user_id=new.user_id) then
    raise exception 'Una identidad ligada a un empleado no puede ser personal administrativo';
  end if;
  return new;
end $$;
drop trigger user_roles_guard_admin on public.user_roles;
create trigger user_roles_guard_admin before insert or update or delete on public.user_roles
  for each row execute function public.user_roles_guard_admin();

-- El superadministrador siempre acredita AD, independientemente de flags de perfil.
create or replace function public.sesion_ad_autorizada()
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare actor uuid:=auth.uid(); sid text:=auth.jwt()->>'session_id';
begin
  if actor is null then return coalesce(auth.role(),'')<>'authenticated'; end if;
  if not exists(select 1 from public.profiles where id=actor and acceso_ad_obligatorio)
    and not exists(select 1 from public.user_roles where user_id=actor and role='superadmin')
    and not (public.ad_admin_obligatorio() and exists(select 1 from public.user_roles where user_id=actor and role='admin')) then return true; end if;
  if sid is null or sid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  return exists(select 1 from public.ad_sesiones s
    join public.ad_identidades i on i.usuario_ad=s.usuario_ad and i.user_id=s.user_id and i.activo
    join auth.sessions a on a.id=s.session_id and a.user_id=s.user_id
    where s.session_id=sid::uuid and s.user_id=actor and s.created_at<=now() and s.created_at>now()-interval '8 hours');
end $$;

-- my_owner_id/is_staff/has_permiso conservan su alcance operativo admin/auxiliar.
create function public.ecosistema_superadmin()
returns uuid language sql stable security definer set search_path=public,pg_temp as $$
  select r.owner_id from public.user_roles r
  where r.user_id=auth.uid() and r.role='superadmin' and public.usuario_habilitado(auth.uid())
    and public.sesion_ad_autorizada()
$$;
revoke all on function public.ecosistema_superadmin() from public,anon;
grant execute on function public.ecosistema_superadmin() to authenticated,service_role;

alter policy "Ver roles propios o admin" on public.user_roles using (
  (select public.usuario_habilitado(auth.uid())) and (
    user_id=(select auth.uid())
    or ((select public.has_role(auth.uid(),'admin')) and owner_id=(select public.my_owner_id()))
    or owner_id=(select public.ecosistema_superadmin())
  )
);
alter policy "Ver perfil propio o personal" on public.profiles using (
  id=(select auth.uid()) or ((select public.is_staff(auth.uid())) and (
    id=(select public.my_owner_id())
    or id in(select user_id from public.user_roles where owner_id=(select public.my_owner_id()))
    or id in(select user_id from public.empleados where owner_id=(select public.my_owner_id()) and user_id is not null)
  )) or id=(select public.ecosistema_superadmin())
    or id in(select user_id from public.user_roles where owner_id=(select public.ecosistema_superadmin()))
);

-- Solo lectura de auditoría para gobierno. Los administradores siguen generando
-- evidencia y conservan las líneas de tiempo operativas equipo_historial/actas.
create or replace function public.puede_ver_evento_auditoria(p_id bigint)
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare a public.auditoria; o uuid; scope uuid:=public.ecosistema_superadmin();
begin
  if scope is null then return false; end if;
  select * into a from public.auditoria where id=p_id;
  if not found then return false; end if;
  o:=coalesce(a.owner_id,app_private.owner_evento_auditoria(a.tabla,a.registro_id,a.user_id,a.antes,a.despues));
  return coalesce(o=scope,false);
end $$;
drop policy "Admin ve auditoria" on public.auditoria;
create policy "Superadministrador ve auditoria" on public.auditoria for select to authenticated using (
  owner_id=(select public.ecosistema_superadmin())
  or (owner_id is null and public.puede_ver_evento_auditoria(id))
);

create function app_private.revocar_sesiones_cuenta(p_user uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  -- Algunas instalaciones de pruebas no incluyen refresh_tokens. Auth sí la incluye.
  if to_regclass('auth.refresh_tokens') is not null then
    execute 'delete from auth.refresh_tokens where user_id::text=$1' using p_user::text;
  end if;
  delete from auth.sessions where user_id=p_user;
  delete from public.ad_sesiones where user_id=p_user;
end $$;
revoke all on function app_private.revocar_sesiones_cuenta(uuid) from public,anon,authenticated,service_role;
create function app_private.revocar_sesiones_cambio_acceso()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_table_name='user_roles' then
    if tg_op='DELETE' then perform app_private.revocar_sesiones_cuenta(old.user_id);
    elsif old.role is distinct from new.role or old.owner_id is distinct from new.owner_id or old.user_id is distinct from new.user_id then
      perform app_private.revocar_sesiones_cuenta(old.user_id);
      if old.user_id<>new.user_id then perform app_private.revocar_sesiones_cuenta(new.user_id); end if;
    end if;
  elsif tg_table_name='profiles' then
    if old.activo is distinct from new.activo or old.acceso_ad_obligatorio is distinct from new.acceso_ad_obligatorio then
      perform app_private.revocar_sesiones_cuenta(new.id);
    end if;
  elsif old.activo is distinct from new.activo or old.user_id is distinct from new.user_id or old.usuario_ad is distinct from new.usuario_ad then
    perform app_private.revocar_sesiones_cuenta(old.user_id);
    if old.user_id<>new.user_id then perform app_private.revocar_sesiones_cuenta(new.user_id); end if;
  end if;
  return coalesce(new,old);
end $$;
revoke all on function app_private.revocar_sesiones_cambio_acceso() from public,anon,authenticated,service_role;
create trigger revocar_sesiones_roles after update or delete on public.user_roles for each row execute function app_private.revocar_sesiones_cambio_acceso();
create trigger revocar_sesiones_perfil after update on public.profiles for each row execute function app_private.revocar_sesiones_cambio_acceso();
create trigger revocar_sesiones_vinculo after update on public.ad_identidades for each row execute function app_private.revocar_sesiones_cambio_acceso();

-- ACL de EXECUTE y rol SQL efectivo; las variables JWT/app.* no otorgan acceso.
create function app_private.exigir_gobierno_servidor()
returns void language plpgsql set search_path=public,pg_temp as $$
begin
  if current_setting('role',true) is distinct from 'service_role' then raise exception 'Operación exclusiva del servidor'; end if;
  perform app_private.exigir_servidor();
end $$;
revoke all on function app_private.exigir_gobierno_servidor() from public,anon,authenticated,service_role;
create function app_private.ecosistema_actor_superadmin(p_actor uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare scope uuid;
begin
  perform app_private.exigir_gobierno_servidor();
  select r.owner_id into scope from public.user_roles r join public.profiles p on p.id=r.user_id and p.activo
    where r.user_id=p_actor and r.role='superadmin' for update of r,p;
  if scope is null or not exists(select 1 from public.ad_sesiones s
    join public.ad_identidades i on i.user_id=s.user_id and i.usuario_ad=s.usuario_ad and i.activo
    join auth.sessions a on a.id=s.session_id and a.user_id=s.user_id
    where s.user_id=p_actor and s.created_at<=now() and s.created_at>now()-interval '8 hours') then
    raise exception 'Solo superadministrador activo con sesión AD vigente';
  end if;
  return scope;
end $$;
revoke all on function app_private.ecosistema_actor_superadmin(uuid) from public,anon,authenticated,service_role;

create function public.registrar_administrador(p_actor uuid,p_user uuid,p_usuario_ad text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare scope uuid; usuario text:=lower(btrim(p_usuario_ad));
begin
  scope:=app_private.ecosistema_actor_superadmin(p_actor);
  if p_actor=p_user or usuario is null or usuario !~ '^[a-z0-9._-]{1,64}$' then raise exception 'Identidad administradora inválida'; end if;
  perform 1 from public.profiles where id=p_user for update;
  if not found then raise exception 'La cuenta debe prepararse antes del registro'; end if;
  if exists(select 1 from public.user_roles where user_id=p_user)
    or exists(select 1 from public.ad_identidades where user_id=p_user or usuario_ad=usuario)
    or exists(select 1 from public.empleados where user_id=p_user) then raise exception 'La identidad ya tiene un rol o vinculación'; end if;
  insert into public.user_roles(user_id,role,owner_id) values(p_user,'admin',scope);
  insert into public.ad_identidades(usuario_ad,user_id,activo) values(usuario,p_user,true);
  update public.profiles set activo=true,acceso_ad_obligatorio=true where id=p_user;
  delete from public.user_permisos where user_id=p_user;
  perform app_private.revocar_sesiones_cuenta(p_user);
  insert into public.auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'usuarios','ADMIN_ALTA',p_user::text,'Administrador corporativo registrado. Acceso operativo completo, sin auditoría.');
end $$;
revoke all on function public.registrar_administrador(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.registrar_administrador(uuid,uuid,text) to service_role;

create function public.cambiar_estado_administrador(p_actor uuid,p_user uuid,p_activo boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare scope uuid;
begin
  scope:=app_private.ecosistema_actor_superadmin(p_actor);
  if p_actor=p_user or p_activo is null then raise exception 'Destino inválido'; end if;
  perform 1 from public.user_roles r join public.profiles p on p.id=r.user_id
    where r.user_id=p_user and r.role='admin' and r.owner_id=scope for update of r,p;
  if not found then raise exception 'Administrador ajeno al ecosistema'; end if;
  if not exists(select 1 from public.ad_identidades where user_id=p_user) then raise exception 'Administrador sin vinculación AD'; end if;
  update public.profiles set activo=p_activo,acceso_ad_obligatorio=true where id=p_user;
  update public.ad_identidades set activo=p_activo where user_id=p_user;
  perform app_private.revocar_sesiones_cuenta(p_user);
  insert into public.auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'usuarios',case when p_activo then 'ADMIN_ACTIVAR' else 'ADMIN_SUSPENDER' end,p_user::text,
      case when p_activo then 'Administrador habilitado; requiere nuevo ingreso AD.' else 'Administrador suspendido y sesiones revocadas.' end);
end $$;
revoke all on function public.cambiar_estado_administrador(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.cambiar_estado_administrador(uuid,uuid,boolean) to service_role;

-- El portal permanece desactivado cuando no hay configuración. No depende del
-- orden de administradores ni hereda metadata de una identidad reemplazada.
create table public.configuracion_ecosistema(
  owner_id uuid primary key,
  portal_empleados_activo boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.configuracion_ecosistema enable row level security;
revoke all on public.configuracion_ecosistema from public,anon,authenticated;
grant select on public.configuracion_ecosistema to service_role;
create function public.leer_portal_empleados_activo(p_actor uuid default null)
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare scope uuid;
begin
  perform app_private.exigir_gobierno_servidor();
  if p_actor is null then select owner_id into scope from public.user_roles where role='superadmin';
  else select r.owner_id into scope from public.user_roles r join public.profiles p on p.id=r.user_id and p.activo
    where r.user_id=p_actor and r.role='admin'; end if;
  return coalesce((select portal_empleados_activo from public.configuracion_ecosistema where owner_id=scope),false);
end $$;
create function public.guardar_portal_empleados_activo(p_actor uuid,p_activo boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare scope uuid;
begin
  perform app_private.exigir_gobierno_servidor();
  select r.owner_id into scope from public.user_roles r join public.profiles p on p.id=r.user_id and p.activo
    where r.user_id=p_actor and r.role='admin' for update of r,p;
  if scope is null or p_activo is null then raise exception 'Solo administrador activo con ecosistema'; end if;
  insert into public.configuracion_ecosistema(owner_id,portal_empleados_activo) values(scope,p_activo)
    on conflict(owner_id) do update set portal_empleados_activo=excluded.portal_empleados_activo,updated_at=now();
  insert into public.auditoria(user_id,tabla,accion,registro_id,detalle)
    values(p_actor,'configuracion','PORTAL',scope::text,case when p_activo then 'Portal habilitado' else 'Portal deshabilitado' end);
end $$;
revoke all on function public.leer_portal_empleados_activo(uuid),public.guardar_portal_empleados_activo(uuid,boolean) from public,anon,authenticated;
grant execute on function public.leer_portal_empleados_activo(uuid),public.guardar_portal_empleados_activo(uuid,boolean) to service_role;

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
  select owner_id into result from user_roles where user_id=p_actor and role in ('superadmin','admin','auxiliar')
    order by case when role='admin' then 0 else 1 end limit 1;
  return result;
end $$;

create or replace function public.validar_referencias_ecosistema()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.owner_id is null then raise exception 'El ecosistema es obligatorio'; end if;
  if tg_table_name='empleados' then
    perform app_private.catalogo_valido(new.area_id,new.owner_id,'area');
    perform app_private.catalogo_valido(new.sede_id,new.owner_id,'sede');
    perform app_private.catalogo_valido(new.empresa_id,new.owner_id,'empresa');
    if new.user_id is not null and exists(select 1 from public.user_roles where user_id=new.user_id and role in ('superadmin','admin','auxiliar')) then
      raise exception 'No se puede vincular una identidad administrativa a un empleado';
    end if;
  elsif tg_table_name='equipos' then
    perform app_private.catalogo_valido(new.tipo_id,new.owner_id,'tipo_equipo');
    perform app_private.catalogo_valido(new.marca_id,new.owner_id,'marca');
    perform app_private.catalogo_valido(new.sede_id,new.owner_id,'sede');
    perform app_private.proveedor_valido(new.proveedor_id,new.owner_id);
    perform app_private.proveedor_valido(new.reparacion_proveedor_id,new.owner_id);
    if new.empleado_id is not null and not exists(select 1 from public.empleados where id=new.empleado_id and owner_id=new.owner_id) then
      raise exception 'Empleado ajeno al ecosistema';
    end if;
  elsif tg_table_name='actas' then
    if not exists(select 1 from public.empleados where id=new.empleado_id and owner_id=new.owner_id) then
      raise exception 'Empleado ajeno al ecosistema';
    end if;
    if new.prestamo_reparacion_equipo_id is not null and not exists(select 1 from public.equipos where id=new.prestamo_reparacion_equipo_id and owner_id=new.owner_id) then
      raise exception 'Equipo de reparación ajeno al ecosistema';
    end if;
  elsif tg_table_name in ('alertas_stock_config','articulo_proveedores') then
    perform app_private.catalogo_valido(new.tipo_id,new.owner_id,'tipo_equipo');
    if tg_table_name='articulo_proveedores' then perform app_private.proveedor_valido(new.proveedor_id,new.owner_id); end if;
  elsif tg_table_name='pedidos_compra' then
    perform app_private.proveedor_valido(new.proveedor_id,new.owner_id);
  elsif tg_table_name='pedido_lineas' then
    perform app_private.catalogo_valido(new.tipo_id,new.owner_id,'tipo_equipo');
    if not exists(select 1 from public.pedidos_compra where id=new.pedido_id and owner_id=new.owner_id) then
      raise exception 'Pedido ajeno al ecosistema';
    end if;
  end if;
  return new;
end $$;
