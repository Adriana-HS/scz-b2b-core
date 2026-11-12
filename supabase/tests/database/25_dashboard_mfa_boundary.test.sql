-- RF-40: la API de datos también exige MFA cuando corresponde al usuario.
BEGIN;
\ir _fixtures.psql
SELECT no_plan();
INSERT INTO storage.objects(bucket_id,name) VALUES
 ('qr-receipts','a0000000-0000-4000-8000-000000000000/synthetic.jpg');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal1');
SELECT is((SELECT count(*)::int FROM public.catalog_items),0,'OWNER con primer factor no lee datos por API directa');
SELECT is((SELECT count(*)::int FROM public.organization_members),0,'bootstrap no expone la tabla completa de membresías');
SELECT is((SELECT count(*)::int FROM storage.objects),0,'OWNER sin MFA tampoco lee comprobantes');
SELECT throws_like($$ SELECT public.reject_payment_evidence('ee000000-0000-4000-8000-000000000001',
    'REJECTED_OTHER','Prueba sintética') $$,'%Completa MFA%','RPC DEFINER de rechazo exige completar MFA antes de leer');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT is((SELECT count(*)::int FROM public.catalog_items),3,'OWNER con segundo factor lee su tenant');
SELECT is((SELECT count(*)::int FROM storage.objects),1,'OWNER con MFA conserva acceso a su comprobante');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal1');
SELECT is((SELECT count(*)::int FROM public.catalog_items),3,'STAFF sin factor configurado conserva acceso');
SELECT tests.reset();
INSERT INTO auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) VALUES
 ('fa000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000002','totp','verified',now(),now());
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal1');
SELECT is((SELECT count(*)::int FROM public.catalog_items),0,'STAFF que activó MFA debe completarlo también en la API');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal2');
SELECT is((SELECT count(*)::int FROM public.catalog_items),3,'STAFF con MFA completo recupera acceso');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000003','aal1');
SELECT is((SELECT count(*)::int FROM public.catalog_items),3,'AUDITOR sin factor conserva lectura');
SELECT tests.reset();
DELETE FROM auth.sessions WHERE user_id='a1000000-0000-4000-8000-000000000003';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000003','aal1');
SELECT throws_like('SELECT count(*) FROM public.catalog_items','%Sesión humana%','sesión revocada no lee datos aunque el JWT siga vigente');
SELECT tests.reset();
UPDATE public.organizations SET is_active=false WHERE id='a0000000-0000-4000-8000-000000000000';
INSERT INTO public.organization_members(organization_id,user_id,role) VALUES
 ('b0000000-0000-4000-8000-000000000000','a1000000-0000-4000-8000-000000000001','STAFF');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal1');
SELECT is((SELECT count(*)::int FROM public.catalog_items),1,'ser OWNER de un negocio inactivo no bloquea su rol STAFF activo');
SELECT tests.reset();
SELECT tests.as_backend('b0000000-0000-4000-8000-000000000000');
SELECT is((SELECT count(*)::int FROM public.catalog_items),1,'backend no queda sujeto a la sesión/MFA humana');
SELECT tests.reset();
-- Guarda estructural para tablas normales ('r') y particionadas ('p'): una consulta
-- al padre particionado aplica SOLO las políticas del padre.
CREATE FUNCTION pg_temp.tables_without_dashboard_guard() RETURNS int LANGUAGE sql STABLE AS $$
    SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND ((n.nspname IN ('public','private') AND EXISTS (
       SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='organization_id' AND a.attnum>0 AND NOT a.attisdropped))
       OR (n.nspname='public' AND c.relname IN ('organizations','profiles'))
       OR (n.nspname='storage' AND c.relname='objects'))
    AND NOT EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='dashboard_session'
       AND NOT p.polpermissive AND p.polroles=ARRAY['authenticated'::regrole::oid])
$$;
SELECT is(pg_temp.tables_without_dashboard_guard(),0,
    'toda tabla de negocio tiene el requisito restrictivo de sesión/MFA humana');
CREATE TABLE public.zz_guard_probe(organization_id uuid NOT NULL, id uuid NOT NULL)
    PARTITION BY LIST (organization_id);
SELECT is(pg_temp.tables_without_dashboard_guard(),1,
    'la guarda estructural también detecta una tabla de negocio particionada sin el requisito');
DROP TABLE public.zz_guard_probe;
SELECT is((SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef AND has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND p.proname NOT IN ('approve_payment_evidence','reject_payment_evidence')),0,
    'ninguna otra RPC pública DEFINER omite RLS sin revisar el requisito de acceso');
SELECT * FROM finish();
ROLLBACK;
