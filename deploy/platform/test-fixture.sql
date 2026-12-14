-- Synthetic fixture for an EMPTY, isolated QA database only.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM auth.users) THEN RAISE EXCEPTION 'Fixture requires empty test database'; END IF; END $$;
INSERT INTO auth.users(id,email,raw_user_meta_data)
VALUES ('91000000-0000-4000-8000-000000000001','admin-qa@finesa.com.co','{"nombre":"Administrador QA"}');
INSERT INTO public.user_roles(user_id,role,owner_id)
VALUES ('91000000-0000-4000-8000-000000000001','admin','91000000-0000-4000-8000-000000000001');
UPDATE public.profiles SET firma_path='qa/tecnico.png' WHERE id='91000000-0000-4000-8000-000000000001';
INSERT INTO public.ad_identidades(usuario_ad,user_id)
VALUES ('adminqa','91000000-0000-4000-8000-000000000001');
INSERT INTO public.catalogo_items(id,tipo,nombre,owner_id)
VALUES ('92000000-0000-4000-8000-000000000001','tipo_equipo','Equipo QA','91000000-0000-4000-8000-000000000001');
INSERT INTO public.empleados(id,nombre,identificacion,email,owner_id)
VALUES ('93000000-0000-4000-8000-000000000001','Empleado QA','999991234','empleado-qa@finesa.com.co','91000000-0000-4000-8000-000000000001');
INSERT INTO public.equipos(id,tipo_id,serie,owner_id)
VALUES ('94000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000001','DOCKER-QA-1','91000000-0000-4000-8000-000000000001');
INSERT INTO public.actas(id,tipo,empleado_id,tecnico_id,owner_id,tecnico_firma_path)
VALUES ('95000000-0000-4000-8000-000000000001','entrega','93000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','qa/tecnico.png');
INSERT INTO public.acta_items(acta_id,equipo_id)
VALUES ('95000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000001');
COMMIT;
