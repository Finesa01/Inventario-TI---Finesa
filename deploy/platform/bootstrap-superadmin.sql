-- Ejecutar explícitamente por TI después de desplegar las migraciones nuevas.
-- No crea cuentas, no consulta contraseñas ni cambia el ecosistema del inventario.
begin;
select pg_advisory_xact_lock(749187320001);
lock table public.user_roles in share row exclusive mode;
do $$
declare target uuid; scope uuid; v_role public.app_role;
begin
  select i.user_id,r.owner_id,r.role into target,scope,v_role
    from public.ad_identidades i
    join public.profiles p on p.id=i.user_id
    join auth.users u on u.id=i.user_id
    join public.user_roles r on r.user_id=i.user_id
    where i.usuario_ad='usrinvti' and i.activo and p.activo
      and lower(p.email)='servicios@finesa.com.co'
      and lower(u.email)='servicios@finesa.com.co'
      and r.role in ('admin','superadmin');
  if target is null or scope is null then
    raise exception 'No se confirmó USRINVTI activo, su correo corporativo y su ecosistema. No se realizaron cambios.';
  end if;
  if exists(select 1 from public.user_roles where role='superadmin' and user_id<>target) then
    raise exception 'Existe otro superadministrador. No se reemplaza automáticamente.';
  end if;
  if v_role='superadmin' then
    raise notice 'USRINVTI ya es superadministrador; no se modifica la identidad ni su sesión.';
    return;
  end if;
  update public.user_roles set role='superadmin' where user_id=target and role='admin';
  update public.profiles set acceso_ad_obligatorio=true where id=target;
  delete from public.user_permisos where user_id=target;
  update auth.users set raw_app_meta_data=coalesce(raw_app_meta_data,'{}'::jsonb)-'permisos_extra' where id=target;
  insert into public.configuracion_ecosistema(owner_id,portal_empleados_activo) values(scope,false)
    on conflict(owner_id) do update set portal_empleados_activo=false,updated_at=now();
  perform app_private.revocar_sesiones_cuenta(target);
  insert into public.auditoria(user_id,tabla,accion,registro_id,antes,despues,detalle)
    values(null,'usuarios','INICIALIZAR_SUPERADMIN',target::text,
      jsonb_build_object('owner_id',scope,'rol','admin'),
      jsonb_build_object('owner_id',scope,'rol','superadmin','usuario_ad','usrinvti'),
      'TI habilitó USRINVTI como superadministrador. Se conservan identidad, ecosistema y trazabilidad; requiere nuevo ingreso AD.');
end $$;
commit;
