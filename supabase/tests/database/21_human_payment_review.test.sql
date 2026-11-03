BEGIN;
\ir _fixtures.psql
SELECT no_plan();
\ir _payment_review.psql
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT throws_like($$ SELECT public.approve_payment_evidence('ee000000-0000-4000-8000-000000000342','NaN') $$,
                  '%Monto inválido%', 'NaN no puede entrar al libro ni confirmar una orden');
SELECT tests.reset();
SELECT is((SELECT count(*)::int FROM public.payments WHERE evidence_id='ee000000-0000-4000-8000-000000000342'),
          0,'Rechazar NaN no tiene efectos parciales');
SELECT is(private.numeric_is_finite('NaN'),false,'NaN no es dinero finito');
SELECT is(private.numeric_is_finite('Infinity'),false,'Infinity no es dinero finito');
SELECT is(private.numeric_is_finite(0),true,'Cero es finito; el rango lo decide cada campo');
-- Guarda estructural para tablas normales y particionadas (las particionadas son
-- relkind 'p'; consultarlas usa las restricciones del padre).
CREATE FUNCTION pg_temp.numeric_without_finite_guard() RETURNS int LANGUAGE sql STABLE AS $$
    SELECT count(*)::int FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
      AND a.atttypid='numeric'::regtype AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint con
        WHERE con.conrelid=c.oid AND con.conname='finite_'||a.attname)
$$;
SELECT is(pg_temp.numeric_without_finite_guard(),0,'Toda columna numeric pública actual tiene guarda de finitud');
CREATE TABLE public.zz_finite_probe(organization_id uuid NOT NULL, amount_bs numeric(12,2))
    PARTITION BY LIST (organization_id);
SELECT is(pg_temp.numeric_without_finite_guard(),1,'La guarda de finitud también detecta tablas particionadas');
DROP TABLE public.zz_finite_probe;
SELECT ok(NOT has_function_privilege('app_backend','public.approve_payment_evidence(uuid,numeric,text)','EXECUTE'),
          'Backend automático no llama la RPC humana');
DELETE FROM auth.sessions WHERE id='a1000000-0000-4000-8000-000000000001';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT throws_like($$ SELECT public.approve_payment_evidence('ee000000-0000-4000-8000-000000000341') $$,
                  '%Sesión humana%', 'JWT con MFA de una sesión revocada no aprueba');
SELECT tests.reset();
SELECT * FROM finish();
ROLLBACK;
