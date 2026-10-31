BEGIN;
\ir _fixtures.psql
SELECT no_plan();
INSERT INTO public.organization_members(organization_id,user_id,role) VALUES
 ('b0000000-0000-4000-8000-000000000000','a1000000-0000-4000-8000-000000000001','STAFF');
INSERT INTO auth.users(id,email) VALUES('a1000000-0000-4000-8000-000000000009','sin.negocio@example.test');
INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES
 ('a1000000-0000-4000-8000-000000000009','a1000000-0000-4000-8000-000000000009',now(),now());
SELECT ok(NOT has_function_privilege('anon','public.dashboard_context()','EXECUTE'),'anon sin contexto del dashboard');
SELECT ok(NOT has_function_privilege('app_backend','public.dashboard_context()','EXECUTE'),'backend sin contexto humano');
SELECT ok(NOT has_function_privilege('service_role','public.dashboard_context()','EXECUTE'),'service role sin esta RPC humana');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal1');
SELECT is(public.dashboard_context()->>'aal','aal1','aal viene del JWT actual');
SELECT is(jsonb_array_length(public.dashboard_context()->'memberships'),2,'solo membresías del usuario en ambos negocios');
SELECT is((SELECT m->>'role' FROM jsonb_array_elements(public.dashboard_context()->'memberships') m
           WHERE m->>'organization_id'='a0000000-0000-4000-8000-000000000000'),'OWNER','rol alto solo en A');
SELECT is((SELECT m->>'role' FROM jsonb_array_elements(public.dashboard_context()->'memberships') m
           WHERE m->>'organization_id'='b0000000-0000-4000-8000-000000000000'),'STAFF','rol bajo en B se conserva');
SELECT ok(NOT(public.dashboard_context() ?| ARRAY['email','access_token','refresh_token','bank_accounts','customers']),
          'el contexto no devuelve credenciales ni datos del negocio');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal2');
SELECT is(public.dashboard_context()->>'aal','aal2','nuevo JWT refleja MFA verificado');
SELECT is(jsonb_array_length(public.dashboard_context()->'memberships'),1,'STAFF no recibe membresías de colegas');
SELECT is(public.dashboard_context()->'memberships'->0->>'role','STAFF','STAFF no hereda OWNER del mismo negocio');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000003');
SELECT is(public.dashboard_context()->'memberships'->0->>'role','AUDITOR','AUDITOR recibe su rol real');
SELECT tests.as_user('b1000000-0000-4000-8000-000000000001');
SELECT is(jsonb_array_length(public.dashboard_context()->'memberships'),1,'otro usuario solo recibe su propia membresía');
SELECT is(public.dashboard_context()->'memberships'->0->>'organization_id',
          'b0000000-0000-4000-8000-000000000000','otro tenant no obtiene A');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000009');
SELECT is(public.dashboard_context()->'memberships','[]'::jsonb,'usuario sin negocio no gana acceso');
SELECT tests.reset();
UPDATE public.organizations SET is_active=false WHERE id='a0000000-0000-4000-8000-000000000000';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001');
SELECT is(jsonb_array_length(public.dashboard_context()->'memberships'),1,'organización inactiva excluida');
SELECT tests.reset();
UPDATE public.organizations SET is_active=true,deleted_at=now() WHERE id='a0000000-0000-4000-8000-000000000000';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001');
SELECT is(jsonb_array_length(public.dashboard_context()->'memberships'),1,'organización dada de baja excluida');
SELECT tests.reset();
UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id='a1000000-0000-4000-8000-000000000001';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT throws_like('SELECT public.dashboard_context()','%Sesión humana%','sesión vencida falla cerrado');
SELECT tests.reset();
UPDATE auth.users SET banned_until=now()+interval '1 hour' WHERE id='a1000000-0000-4000-8000-000000000002';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal2');
SELECT throws_like('SELECT public.dashboard_context()','%Sesión humana%','usuario suspendido no recibe contexto');
SELECT tests.reset();
DELETE FROM auth.sessions WHERE id='a1000000-0000-4000-8000-000000000003';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000003','aal2');
SELECT throws_like('SELECT public.dashboard_context()','%Sesión humana%','JWT de sesión revocada no abre el panel');
SELECT tests.reset();
SELECT * FROM finish();
ROLLBACK;
