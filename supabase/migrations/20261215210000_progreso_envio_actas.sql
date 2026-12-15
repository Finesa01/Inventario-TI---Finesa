-- Progreso técnico privado del envío. No modifica documentos, tokens ni evidencia histórica.
alter table public.acta_correos
  add column fase text,
  add column actualizado_at timestamptz not null default now(),
  add column codigo_error text,
  add constraint acta_correos_fase_valida check (fase in (
    'preparando_pdf','conectando','negociando_tls','autenticando','remitente',
    'destinatario','transfiriendo','confirmando','reintentando'
  )),
  add constraint acta_correos_codigo_error_seguro
    check (codigo_error ~ '^[A-Z][A-Z0-9_]{0,63}$');

comment on column public.acta_correos.fase is 'Última fase del trabajo de envío; NULL conserva compatibilidad con solicitudes previas.';
comment on column public.acta_correos.codigo_error is 'Código controlado, sin respuestas SMTP, credenciales ni detalles de conexión.';

create or replace function app_private.auditar_correo_acta()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' and old.aceptado_at is not null then raise exception 'La evidencia de aceptación es inmutable'; end if;
  if tg_op='UPDATE' and (new.snapshot is distinct from old.snapshot or new.destinatario is distinct from old.destinatario
      or new.token_id is distinct from old.token_id or new.acta_id is distinct from old.acta_id or new.actor_id is distinct from old.actor_id) then
    raise exception 'La versión enviada es inmutable. Genere una nueva solicitud';
  end if;
  new.actualizado_at:=clock_timestamp();
  if tg_op='UPDATE' and new.estado is distinct from old.estado then
    insert into auditoria(user_id,tabla,accion,registro_id,detalle)
      values(case when new.estado='aceptado' then null else new.actor_id end,'actas','CORREO',new.acta_id::text,
        'Solicitud '||new.id||' · '||new.estado||' · '||new.destinatario);
  end if;
  return new;
end $$;

-- Conserva el plazo de preparar_correo_acta: una solicitud reciente nunca se recupera.
-- Comparte el lock del acta con la preparación de reenvíos para serializar ambos caminos.
-- Una fase persistida puede haberse quedado atrás: todo envío SMTP iniciado es incierto
-- tras una interrupción. Sólo los fallos observados por el trabajador permiten otra conclusión.
create function public.recuperar_envio_acta_interrumpido(p_acta uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare recuperados integer;
begin
  perform app_private.exigir_servidor();
  perform 1 from public.actas where id=p_acta for update;
  if not found then return 0; end if;

  update public.acta_correos c set
    estado=case when c.estado='enviando' or c.fase in ('transfiriendo','confirmando')
      then 'incierto' else 'error' end,
    codigo_error=case when c.estado='enviando' or c.fase in ('transfiriendo','confirmando')
      then 'ENVIO_INCIERTO' else 'ENVIO_INTERRUMPIDO' end,
    error=case when c.estado='enviando' or c.fase in ('transfiriendo','confirmando')
      then 'El envío se interrumpió sin confirmar la entrega. El correo podría haber sido recibido.'
      else 'El envío se interrumpió antes de transferir el correo. Puede volver a intentarlo.' end
  where c.acta_id=p_acta
    and c.estado in ('preparando','enviando')
    and c.invalidado_at is null
    and c.aceptado_at is null
    and c.created_at<=clock_timestamp()-interval '3 minutes';
  get diagnostics recuperados=row_count;
  return recuperados;
end $$;

revoke all on function public.recuperar_envio_acta_interrumpido(uuid) from public,anon,authenticated;
grant execute on function public.recuperar_envio_acta_interrumpido(uuid) to service_role;
