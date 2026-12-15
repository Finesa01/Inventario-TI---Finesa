-- SEC-03/04/05/06. No reescribe actas, movimientos ni eventos históricos.
-- La prueba corporativa vence ocho horas después del ingreso, aunque Auth renueve el JWT.
create or replace function public.sesion_ad_autorizada()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare actor uuid := auth.uid(); sid text := auth.jwt()->>'session_id';
begin
  if actor is null then return coalesce(auth.role(), '') <> 'authenticated'; end if;
  if not exists (select 1 from public.profiles where id=actor and acceso_ad_obligatorio)
    and not (public.ad_admin_obligatorio() and exists (
      select 1 from public.user_roles where user_id=actor and role='admin'
    )) then return true; end if;
  if sid is null or sid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  return exists (
    select 1 from public.ad_sesiones s
    join public.ad_identidades i on i.usuario_ad=s.usuario_ad and i.user_id=s.user_id and i.activo
    join auth.sessions a on a.id=s.session_id and a.user_id=s.user_id
    where s.session_id=sid::uuid and s.user_id=actor
      and s.created_at <= now() and s.created_at > now() - interval '8 hours'
  );
end $$;

-- El repositorio y los documentos no son visibles por ser auxiliar solamente.
-- El autor conserva acceso si mantiene el permiso del tipo; reportes solo lee
-- los metadatos de actas firmadas. Estadísticas usa RPC agregadas (más abajo).
alter policy "Ver actas" on public.actas using (
  empleado_id = (select public.my_empleado_id())
  or (owner_id = (select public.my_owner_id()) and (
    (select public.has_permiso(auth.uid(),'repositorio_ver'))
    or (select public.has_permiso(auth.uid(),'firmas_capturar'))
    or (estado='firmada' and (select public.has_permiso(auth.uid(),'reportes_exportar')))
    or (tecnico_id = (select auth.uid()) and (
      (tipo='entrega' and (select public.has_permiso(auth.uid(),'actas_entrega')))
      or (tipo='devolucion' and (select public.has_permiso(auth.uid(),'actas_devolucion')))
      or (tipo='cambio' and (select public.has_permiso(auth.uid(),'actas_entrega'))
        and (select public.has_permiso(auth.uid(),'actas_devolucion')))
    ))
  ))
);
alter policy "Ver items de actas visibles" on public.acta_items using (
  exists(select 1 from public.actas a where a.id=acta_items.acta_id)
);
alter policy "Agregar items a acta propia pendiente" on public.acta_items with check (
  exists(select 1 from public.actas a where a.id=acta_items.acta_id
    and a.owner_id=(select public.my_owner_id()) and a.tecnico_id=(select auth.uid()) and a.estado='pendiente'
    and ((a.tipo='entrega' and (select public.has_permiso(auth.uid(),'actas_entrega')))
      or (a.tipo='devolucion' and (select public.has_permiso(auth.uid(),'actas_devolucion')))
      or (a.tipo='cambio' and (select public.has_permiso(auth.uid(),'actas_entrega'))
        and (select public.has_permiso(auth.uid(),'actas_devolucion')))))
);
alter policy "Personal ve actas" on storage.objects using (
  bucket_id='actas' and exists(
    select 1 from public.actas a where split_part(name,'/',1)=a.id::text and (
      a.empleado_id=(select public.my_empleado_id())
      or (a.owner_id=(select public.my_owner_id()) and (select public.is_staff(auth.uid())) and (
        (select public.has_permiso(auth.uid(),'repositorio_ver'))
        or (select public.has_permiso(auth.uid(),'firmas_capturar'))
        or (a.tecnico_id=(select auth.uid()) and (
          (a.tipo='entrega' and (select public.has_permiso(auth.uid(),'actas_entrega')))
          or (a.tipo='devolucion' and (select public.has_permiso(auth.uid(),'actas_devolucion')))
          or (a.tipo='cambio' and (select public.has_permiso(auth.uid(),'actas_entrega'))
            and (select public.has_permiso(auth.uid(),'actas_devolucion')))
        ))
      ))))
);

-- INVOKER distingue una edición REST directa de una RPC SECURITY DEFINER.
-- No depende de variables app.* que un cliente SQL pudiera fijar.
create function public.equipos_campos_reservados()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if current_user='authenticated' then
    if tg_op='INSERT' then
      new.created_by:=auth.uid(); new.created_at:=now(); new.updated_at:=now(); new.codigo_interno:=false;
      if new.prestamo_hasta is not null or new.baja_documento_path is not null
        or new.reparacion_inicio is not null or new.reparacion_proveedor_id is not null then
        raise exception 'Los datos de préstamo, reparación y baja se registran mediante su operación autorizada';
      end if;
    elsif new.serie is distinct from old.serie then
      raise exception 'El número de serie no se puede modificar. Solo el Administrador puede corregirlo indicando un motivo.';
    elsif new.estado is distinct from old.estado or new.empleado_id is distinct from old.empleado_id then
      raise exception 'El estado del equipo solo cambia mediante actas firmadas o con un motivo registrado.';
    elsif new.id is distinct from old.id or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at
      or new.codigo_interno is distinct from old.codigo_interno
      or new.prestamo_hasta is distinct from old.prestamo_hasta
      or new.baja_documento_path is distinct from old.baja_documento_path
      or new.reparacion_inicio is distinct from old.reparacion_inicio
      or new.reparacion_proveedor_id is distinct from old.reparacion_proveedor_id then
      raise exception 'Los campos de trazabilidad, préstamo, reparación y baja solo cambian mediante su operación autorizada';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.equipos_campos_reservados() from public,anon,authenticated,service_role;
create trigger equipos_aa_campos_reservados before insert or update on public.equipos
  for each row execute function public.equipos_campos_reservados();

create function public.pedidos_campos_reservados()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if current_user='authenticated' then
    if tg_op='INSERT' then
      if new.estado<>'borrador' then raise exception 'El pedido debe crearse como borrador o mediante crear_pedido'; end if;
      new.creado_por:=auth.uid(); new.creado_nombre:=(select nombre from public.profiles where id=auth.uid());
      new.created_at:=now(); new.updated_at:=now(); new.cerrado_at:=null;
    elsif tg_op='DELETE' then
      if old.estado<>'borrador' then raise exception 'Solo se puede eliminar un borrador'; end if;
      return old;
    else
      if new.id is distinct from old.id or new.creado_por is distinct from old.creado_por or new.creado_nombre is distinct from old.creado_nombre
        or new.created_at is distinct from old.created_at or new.numero is distinct from old.numero then
        raise exception 'La trazabilidad del pedido no puede modificarse';
      end if;
      if new.estado is distinct from old.estado and new.estado not in ('pedido','cancelado') then
        raise exception 'La recepción se registra mediante recibir_pedido_linea';
      end if;
      if new.estado='pedido' and old.estado not in ('borrador','pedido') then
        raise exception 'La transición del pedido no está permitida';
      end if;
      if old.estado in ('recibido','cancelado') then
        raise exception 'El pedido ya está cerrado';
      end if;
      if new.estado='cancelado' and old.estado<>'cancelado' then new.cerrado_at:=now();
      elsif new.cerrado_at is distinct from old.cerrado_at then
        raise exception 'La fecha de cierre se registra al finalizar el pedido';
      end if;
    end if;
  end if;
  return case when tg_op='DELETE' then old else new end;
end $$;
revoke all on function public.pedidos_campos_reservados() from public,anon,authenticated,service_role;
create trigger pedidos_aa_campos_reservados before insert or update or delete on public.pedidos_compra
  for each row execute function public.pedidos_campos_reservados();
revoke insert on public.pedidos_compra from authenticated;
grant insert(proveedor_id,estado,fecha_pedido,fecha_esperada,notas,cancelado_motivo,owner_id)
  on public.pedidos_compra to authenticated;

create or replace function public.pedido_lineas_guardar()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare p public.pedidos_compra;
begin
  select * into p from public.pedidos_compra
    where id=case when tg_op='DELETE' then old.pedido_id else new.pedido_id end for update;
  if current_user='authenticated' or coalesce(current_setting('app.recibiendo_pedido',true),'')<>'1' then
    if p.estado<>'borrador' then raise exception 'Solo se pueden editar líneas de un borrador'; end if;
    if tg_op='INSERT' and new.recibida<>0 then raise exception 'La recepción se registra mediante su RPC'; end if;
    if tg_op='UPDATE' and new.recibida is distinct from old.recibida then raise exception 'La recepción se registra mediante su RPC'; end if;
  end if;
  return case when tg_op='DELETE' then old else new end;
end $$;

create or replace function public.pedidos_validar()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.estado not in ('borrador','pedido','parcial','recibido','cancelado') then raise exception 'Estado inválido'; end if;
  if tg_op='UPDATE' and old.estado in ('recibido','cancelado') and new.estado<>old.estado then raise exception 'El pedido ya está cerrado'; end if;
  if new.estado='cancelado' and coalesce(trim(new.cancelado_motivo),'')='' then raise exception 'Indique el motivo de cancelación'; end if;
  if new.estado='recibido' and (not exists(select 1 from pedido_lineas where pedido_id=new.id)
    or exists(select 1 from pedido_lineas where pedido_id=new.id and recibida<>cantidad)) then
    raise exception 'El pedido no está completamente recibido';
  end if;
  if new.estado='parcial' and (not exists(select 1 from pedido_lineas where pedido_id=new.id and recibida>0)
    or not exists(select 1 from pedido_lineas where pedido_id=new.id and recibida<cantidad)) then
    raise exception 'El estado parcial requiere recepción real y unidades pendientes';
  end if;
  return new;
end $$;

-- Fija el ecosistema al insertar eventos nuevos. Los eventos anteriores no se
-- actualizan: su contexto se resuelve desde el snapshot o el documento existente.
alter table public.auditoria add column owner_id uuid;
create index auditoria_owner_created_idx on public.auditoria(owner_id,created_at desc);
create function app_private.owner_evento_auditoria(p_tabla text,p_registro text,p_actor uuid,p_antes jsonb,p_despues jsonb)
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
  select case when role='admin' then user_id else owner_id end into result
    from user_roles where user_id=p_actor and role in ('admin','auxiliar') order by role limit 1;
  return result;
end $$;
revoke all on function app_private.owner_evento_auditoria(text,text,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
create function app_private.auditoria_fijar_owner()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  new.owner_id:=app_private.owner_evento_auditoria(new.tabla,new.registro_id,new.user_id,new.antes,new.despues);
  return new;
end $$;
revoke all on function app_private.auditoria_fijar_owner() from public,anon,authenticated,service_role;
create trigger auditoria_fijar_owner before insert on public.auditoria
  for each row execute function app_private.auditoria_fijar_owner();

create function public.puede_ver_evento_auditoria(p_id bigint)
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare a public.auditoria; o uuid;
begin
  if not public.has_role(auth.uid(),'admin') or not public.is_active(auth.uid()) then return false; end if;
  select * into a from public.auditoria where id=p_id;
  if not found then return false; end if;
  o:=coalesce(a.owner_id,app_private.owner_evento_auditoria(a.tabla,a.registro_id,a.user_id,a.antes,a.despues));
  return coalesce(o=auth.uid(),false);
end $$;
revoke all on function public.puede_ver_evento_auditoria(bigint) from public,anon;
grant execute on function public.puede_ver_evento_auditoria(bigint) to authenticated,service_role;
alter policy "Admin ve auditoria" on public.auditoria using (
  (select public.has_role(auth.uid(),'admin')) and (
    owner_id=(select auth.uid()) or (owner_id is null and public.puede_ver_evento_auditoria(id))
  )
);

-- Las estadísticas siguientes son agregadas y verifican permiso antes de leer.
-- SECURITY DEFINER evita conceder lectura del repositorio/PDF a estadisticas_ver;
-- todas las fuentes están acotadas al owner que resuelve la identidad vigente.

create or replace function public.estadisticas_inventario(p_sede uuid default null, p_tipo uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_permiso(auth.uid(),'estadisticas_ver') then raise exception 'Sin permiso para consultar estadísticas' using errcode='42501'; end if;
  return (
with e as (
  select eq.*, coalesce(eq.valor_compra, 0) v from equipos eq
  where eq.owner_id = (select public.my_owner_id())
    and (p_sede is null or eq.sede_id = p_sede) and (p_tipo is null or eq.tipo_id = p_tipo)
)
select jsonb_build_object(
  'total', (select count(*) from e),
  'valor_total', (select coalesce(sum(v), 0) from e where estado <> 'de_baja'),
  'valor_por_estado', (select coalesce(jsonb_object_agg(estado, val), '{}') from (select estado, sum(v) val from e group by estado) s),
  'por_estado', (select coalesce(jsonb_object_agg(estado, n), '{}') from (select estado, count(*) n from e group by estado) s),
  'sin_valor', (select count(*) from e where valor_compra is null),
  'por_tipo', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(c.nombre, '—') nombre, count(*) cantidad,
        count(*) filter (where estado = 'disponible') disponibles,
        count(*) filter (where estado = 'asignado') asignados,
        count(*) filter (where estado = 'en_reparacion') en_reparacion,
        count(*) filter (where estado = 'de_baja') de_baja,
        sum(v) valor, round(avg(valor_compra), 0) promedio
      from e left join catalogo_items c on c.id = e.tipo_id group by c.nombre) t),
  'por_marca', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(c.nombre, 'Sin marca') nombre, count(*) cantidad, sum(v) valor from e left join catalogo_items c on c.id = e.marca_id group by c.nombre order by 2 desc limit 15) t),
  'por_sede', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(c.nombre, 'Sin sede') nombre, count(*) cantidad, sum(v) valor from e left join catalogo_items c on c.id = e.sede_id group by c.nombre) t),
  'ingresos_mes', (select coalesce(jsonb_agg(t order by t.mes), '[]') from (
      select to_char(date_trunc('month', fecha_ingreso), 'YYYY-MM') mes, count(*) cantidad, sum(v) valor from e
      where fecha_ingreso >= date_trunc('month', current_date) - interval '11 months' group by 1) t),
  'por_anio', (select coalesce(jsonb_agg(t order by t.anio), '[]') from (
      select anio_compra anio, count(*) cantidad from e where anio_compra is not null group by 1) t),
  'garantia_vencida', (select count(*) from e where garantia_fin < current_date and estado <> 'de_baja'),
  'garantia_por_vencer', (select count(*) from e where garantia_fin between current_date and current_date + 90 and estado <> 'de_baja'),
  'top_proveedores', (select coalesce(jsonb_agg(t order by t.valor desc), '[]') from (
      select coalesce(p.nombre, nullif(e.proveedor, ''), 'Sin proveedor') nombre, count(*) cantidad, sum(v) valor
      from e left join proveedores p on p.id = e.proveedor_id group by 1 order by 3 desc limit 10) t),
  'actas_mes', (select coalesce(jsonb_agg(t order by t.mes), '[]') from (
      select to_char(date_trunc('month', firmado_at), 'YYYY-MM') mes,
        count(*) filter (where tipo = 'entrega') entregas, count(*) filter (where tipo = 'devolucion') devoluciones
      from actas where owner_id = (select public.my_owner_id()) and estado = 'firmada'
        and firmado_at >= date_trunc('month', current_date) - interval '11 months' group by 1) t),
  'actas_firmadas_mes', (select count(*) from actas where owner_id = (select public.my_owner_id()) and estado = 'firmada' and firmado_at >= date_trunc('month', current_date)),
  'actas_pendientes', (select count(*) from actas where owner_id = (select public.my_owner_id()) and estado = 'pendiente')
)
  );
end $$;
revoke all on function public.estadisticas_inventario(uuid,uuid) from public,anon;
grant execute on function public.estadisticas_inventario(uuid,uuid) to authenticated;

create or replace function public.estadisticas_avanzadas(p_sede uuid default null, p_tipo uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_permiso(auth.uid(),'estadisticas_ver') then raise exception 'Sin permiso para consultar estadísticas' using errcode='42501'; end if;
  return (
with e as (
  select eq.* from equipos eq where eq.owner_id = (select public.my_owner_id())
    and (p_sede is null or eq.sede_id = p_sede) and (p_tipo is null or eq.tipo_id = p_tipo)
), r as (
  select rp.* from reparaciones rp join e on e.id = rp.equipo_id
), a as (
  select * from actas where owner_id = (select public.my_owner_id()) and estado <> 'anulada'
)
select jsonb_build_object(
  'fallas_30', (select count(distinct id) from (
      select equipo_id id from r where inicio >= now() - interval '30 days'
      union select id from e where estado = 'de_baja' and updated_at >= now() - interval '30 days') x),
  'fallas_30_prev', (select count(distinct id) from (
      select equipo_id id from r where inicio >= now() - interval '60 days' and inicio < now() - interval '30 days') x),
  'asignados_prev', (select count(*) from e where estado = 'asignado' and created_at < date_trunc('month', current_date)),
  'firmadas', (select count(*) from a where estado = 'firmada'),
  'pendientes', (select count(*) from a where estado = 'pendiente'),
  'firmadas_mes_prev', (select count(*) from a where estado = 'firmada' and firmado_at >= date_trunc('month', current_date) - interval '1 month' and firmado_at < date_trunc('month', current_date)),
  'horas_firma', (select round(avg(extract(epoch from firmado_at - created_at) / 3600)::numeric, 1) from a where estado = 'firmada' and firmado_at is not null),
  'por_tipo_estado', (select coalesce(jsonb_agg(t order by t.total desc), '[]') from (
      select coalesce(c.nombre, '—') nombre, count(*) total,
        count(*) filter (where estado = 'disponible') disponible, count(*) filter (where estado = 'asignado') asignado,
        count(*) filter (where estado = 'en_reparacion') en_reparacion, count(*) filter (where estado = 'de_baja') de_baja
      from e left join catalogo_items c on c.id = e.tipo_id group by c.nombre order by 2 desc limit 12) t),
  'fallas_marca', (select coalesce(jsonb_agg(t order by t.total desc), '[]') from (
      select coalesce(c.nombre, 'Sin marca') nombre,
        (select count(*) from r join e e2 on e2.id = r.equipo_id where e2.marca_id is not distinct from c.id) reparaciones,
        count(*) filter (where e.estado = 'de_baja') bajas,
        count(*) equipos,
        (select count(*) from r join e e2 on e2.id = r.equipo_id where e2.marca_id is not distinct from c.id) + count(*) filter (where e.estado = 'de_baja') total
      from e left join catalogo_items c on c.id = e.marca_id group by c.id, c.nombre) t where t.total > 0 limit 12),
  'fallas_modelo', (select coalesce(jsonb_agg(t order by t.total desc), '[]') from (
      select coalesce(nullif(e.modelo, ''), 'Sin modelo') nombre,
        count(distinct r.id) reparaciones, count(distinct e.id) filter (where e.estado = 'de_baja') bajas,
        count(distinct r.id) + count(distinct e.id) filter (where e.estado = 'de_baja') total
      from e left join r on r.equipo_id = e.id group by 1) t where t.total > 0 limit 12),
  'por_cargo', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(nullif(em.cargo, ''), 'Sin cargo') nombre, count(*) cantidad from e join empleados em on em.id = e.empleado_id where e.estado = 'asignado' group by 1 order by 2 desc limit 15) t),
  'por_area', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(c.nombre, 'Sin área') nombre, count(*) cantidad from e join empleados em on em.id = e.empleado_id left join catalogo_items c on c.id = em.area_id where e.estado = 'asignado' group by 1 order by 2 desc limit 15) t),
  'por_sede_emp', (select coalesce(jsonb_agg(t order by t.cantidad desc), '[]') from (
      select coalesce(c.nombre, 'Sin sede') nombre, count(*) cantidad from e join empleados em on em.id = e.empleado_id left join catalogo_items c on c.id = em.sede_id where e.estado = 'asignado' group by 1 order by 2 desc limit 15) t),
  'movimientos', (select coalesce(jsonb_agg(t order by t.mes), '[]') from (
      select to_char(m, 'YYYY-MM') mes,
        (select count(*) from a where estado = 'firmada' and tipo = 'entrega' and date_trunc('month', firmado_at) = m) entregas,
        (select count(*) from a where estado = 'firmada' and tipo = 'devolucion' and date_trunc('month', firmado_at) = m) devoluciones,
        (select count(*) from e where date_trunc('month', fecha_ingreso) = m) ingresos,
        (select count(*) from e where fecha_ingreso < m + interval '1 month') acumulado
      from generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month') m) t),
  'stock', (select coalesce(jsonb_agg(t order by t.nombre), '[]') from (
      select c.nombre, (select count(*) from equipos x where x.owner_id = (select public.my_owner_id()) and x.tipo_id = s.tipo_id and x.estado = 'disponible') disponibles, s.stock_minimo minimo
      from alertas_stock_config s join catalogo_items c on c.id = s.tipo_id where s.owner_id = (select public.my_owner_id()) and s.activa) t),
  'garantias', jsonb_build_object(
      'd30', (select count(*) from e where estado <> 'de_baja' and garantia_fin between current_date and current_date + 30),
      'd60', (select count(*) from e where estado <> 'de_baja' and garantia_fin between current_date + 31 and current_date + 60),
      'd90', (select count(*) from e where estado <> 'de_baja' and garantia_fin between current_date + 61 and current_date + 90))
)
  );
end $$;
revoke all on function public.estadisticas_avanzadas(uuid,uuid) from public,anon;
grant execute on function public.estadisticas_avanzadas(uuid,uuid) to authenticated;
