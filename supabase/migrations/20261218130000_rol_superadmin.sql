-- Debe confirmar su transacción antes de usar el nuevo valor en otra migración.
alter type public.app_role add value if not exists 'superadmin';
