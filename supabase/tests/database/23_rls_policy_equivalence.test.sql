-- #112/#38: permisos por rol tras completar el requisito de acceso (sesión + MFA).
BEGIN;
\ir _fixtures.psql
SELECT no_plan();
INSERT INTO auth.users(id,email) VALUES
 ('a1000000-0000-4000-8000-000000000004','admin.a@example.test'),
 ('a1000000-0000-4000-8000-000000000009','sin.membresia@example.test');
INSERT INTO auth.sessions(id,user_id,created_at,updated_at)
SELECT id,id,now(),now() FROM auth.users WHERE id IN
 ('a1000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000009');
INSERT INTO public.organization_members(organization_id,user_id,role) VALUES
 ('a0000000-0000-4000-8000-000000000000','a1000000-0000-4000-8000-000000000004','ADMIN'),
 -- Puede leer ambos negocios, pero ser OWNER de A no le da administración de B.
 ('b0000000-0000-4000-8000-000000000000','a1000000-0000-4000-8000-000000000001','STAFF');
INSERT INTO public.bank_accounts(id,organization_id,bank_code,account_holder,account_last4) VALUES
 ('ba000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000000','SINTETICO','Cuenta Sintética','0000'),
 ('ba000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000000','SINTETICO','Cuenta Sintética','0000');
INSERT INTO public.resources(id,organization_id,name) VALUES
 ('ea000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000000','Recurso Sintético');
INSERT INTO public.business_hours(organization_id,resource_id,weekday,opens_at,closes_at) VALUES
 ('a0000000-0000-4000-8000-000000000000','ea000000-0000-4000-8000-000000000001',0,'08:00','18:00');

-- La sonda es INVOKER: ejecuta con los privilegios/RLS de la identidad actual.
-- Incluso una escritura permitida se revierte en su subtransacción; así una celda
-- de la matriz no modifica membresías, datos ni auditoría de las siguientes.
CREATE FUNCTION tests.probe_write(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_rows integer;
BEGIN
    BEGIN
        EXECUTE p_sql;
        GET DIAGNOSTICS v_rows=ROW_COUNT;
        RAISE SQLSTATE 'ZT001';
    EXCEPTION
        WHEN SQLSTATE 'ZT001' THEN RETURN v_rows::text;
        WHEN OTHERS THEN RETURN SQLSTATE;
    END;
END $$;

CREATE FUNCTION tests.rls_role_matrix() RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE r record; v_member boolean; v_admin boolean; v_sensitive boolean;
        v_owner boolean; v_label text; v_org text:='a0000000-0000-4000-8000-000000000000';
        v_other text:='b0000000-0000-4000-8000-000000000000'; t text;
BEGIN
    FOR r IN
        SELECT role,uid,aal FROM (VALUES
          ('OWNER','a1000000-0000-4000-8000-000000000001'::uuid),
          ('ADMIN','a1000000-0000-4000-8000-000000000004'::uuid),
          ('STAFF','a1000000-0000-4000-8000-000000000002'::uuid),
          ('AUDITOR','a1000000-0000-4000-8000-000000000003'::uuid)
        ) users(role,uid) CROSS JOIN (VALUES('aal1'),('aal2')) levels(aal)
        UNION ALL SELECT 'OTHER','b1000000-0000-4000-8000-000000000001'::uuid,'aal2'
        UNION ALL SELECT 'NONE','a1000000-0000-4000-8000-000000000009'::uuid,'aal2'
    LOOP
        PERFORM tests.as_user(r.uid,r.aal);
        v_member:=r.role IN('STAFF','AUDITOR') OR (r.role IN('OWNER','ADMIN') AND r.aal='aal2');
        v_admin:=r.role IN('OWNER','ADMIN') AND r.aal='aal2';
        v_sensitive:=v_admin AND r.aal='aal2';
        v_owner:=r.role='OWNER' AND r.aal='aal2';
        v_label:=r.role||'/'||r.aal||': ';

        FOREACH t IN ARRAY ARRAY['bank_accounts','resources','business_hours'] LOOP
            RETURN NEXT extensions.is(tests.probe_write(format(
                'SELECT * FROM public.%I WHERE organization_id=%L',t,v_org)),
                CASE WHEN v_member THEN '1' ELSE '0' END,v_label||'lectura '||t);
        END LOOP;
        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.bank_accounts(organization_id,bank_code,account_holder,account_last4) VALUES(%L,''SINTETICO'',''Cuenta Sintética'',''0000'')',v_org)),
            CASE WHEN v_sensitive THEN '1' ELSE '42501' END,v_label||'alta de cuenta exige MFA');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'UPDATE public.bank_accounts SET account_holder=account_holder WHERE organization_id=%L',v_org)),
            CASE WHEN v_sensitive THEN '1' ELSE '0' END,v_label||'edición de cuenta exige MFA');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'DELETE FROM public.bank_accounts WHERE organization_id=%L',v_org)),
            CASE WHEN v_sensitive THEN '1' ELSE '0' END,v_label||'baja de cuenta exige MFA');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'UPDATE public.bank_accounts SET organization_id=%L WHERE organization_id=%L',v_other,v_org)),
            CASE WHEN v_sensitive THEN '42501' ELSE '0' END,v_label||'cuenta no se reasigna a otro tenant');

        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.resources(organization_id,name) VALUES(%L,''Recurso Sintético Nuevo'')',v_org)),
            CASE WHEN v_admin THEN '1' ELSE '42501' END,v_label||'alta de recurso requiere acceso completo');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.business_hours(organization_id,resource_id,weekday,opens_at,closes_at) VALUES(%L,''ea000000-0000-4000-8000-000000000001'',1,''08:00'',''18:00'')',v_org)),
            CASE WHEN v_admin THEN '1' ELSE '42501' END,v_label||'alta de horario requiere acceso completo');
        FOREACH t IN ARRAY ARRAY['resources','business_hours'] LOOP
            RETURN NEXT extensions.is(tests.probe_write(format(
                'UPDATE public.%I SET organization_id=organization_id WHERE organization_id=%L',t,v_org)),
                CASE WHEN v_admin THEN '1' ELSE '0' END,v_label||'edición '||t);
            RETURN NEXT extensions.is(tests.probe_write(format(
                'DELETE FROM public.%I WHERE organization_id=%L',t,v_org)),
                CASE WHEN v_admin THEN '1' ELSE '0' END,v_label||'baja '||t);
            RETURN NEXT extensions.is(tests.probe_write(format(
                'UPDATE public.%I SET organization_id=%L WHERE organization_id=%L',t,v_other,v_org)),
                CASE WHEN v_admin THEN '42501' ELSE '0' END,v_label||'WITH CHECK aísla '||t);
        END LOOP;

        RETURN NEXT extensions.is(tests.probe_write(format(
            'UPDATE public.organizations SET name=name WHERE id=%L',v_org)),
            CASE WHEN v_sensitive THEN '1' ELSE '0' END,v_label||'edición de organización exige MFA');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.organization_members(organization_id,user_id,role) VALUES(%L,''a1000000-0000-4000-8000-000000000009'',''STAFF'')',v_org)),
            CASE WHEN v_owner THEN '1' ELSE '42501' END,v_label||'solo OWNER con MFA agrega miembros');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'UPDATE public.organization_members SET role=''AUDITOR'' WHERE organization_id=%L AND user_id=''a1000000-0000-4000-8000-000000000002''',v_org)),
            CASE WHEN v_owner THEN '1' ELSE '0' END,v_label||'solo OWNER con MFA cambia otro miembro');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'DELETE FROM public.organization_members WHERE organization_id=%L AND user_id=''a1000000-0000-4000-8000-000000000002''',v_org)),
            CASE WHEN v_owner THEN '1' ELSE '0' END,v_label||'solo OWNER con MFA elimina otro miembro');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'UPDATE public.organization_members SET role=''ADMIN'' WHERE organization_id=%L AND user_id=%L',v_org,r.uid)),
            '0',v_label||'nadie cambia su propio rol');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'DELETE FROM public.organization_members WHERE organization_id=%L AND user_id=%L',v_org,r.uid)),
            '0',v_label||'nadie elimina su propia membresía');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.exchange_rates(organization_id,rate_bs_per_usd,source,created_by) VALUES(%L,11.68,''REPOSICION_MANUAL'',%L)',v_org,r.uid)),
            CASE WHEN v_sensitive THEN '1' ELSE '42501' END,v_label||'TC exige MFA y autor propio');
        RETURN NEXT extensions.is(tests.probe_write(format(
            'INSERT INTO public.exchange_rates(organization_id,rate_bs_per_usd,source,created_by) VALUES(%L,11.68,''REPOSICION_MANUAL'',''a1000000-0000-4000-8000-000000000009'')',v_org)),
            '42501',v_label||'no suplanta autor del TC');
        PERFORM tests.reset();
    END LOOP;
END $$;
SELECT * FROM tests.rls_role_matrix();

SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT is((SELECT count(*)::int FROM public.bank_accounts),2,'miembro de ambos tenants puede leer ambos');
SELECT is(tests.probe_write($$ UPDATE public.bank_accounts SET account_holder=account_holder
    WHERE organization_id='b0000000-0000-4000-8000-000000000000' $$),'0',
    'OWNER de A y STAFF de B no administra las cuentas de B');
SELECT is(tests.probe_write($$ INSERT INTO public.bank_accounts(organization_id,bank_code,account_holder,account_last4)
    VALUES('b0000000-0000-4000-8000-000000000000','SINTETICO','Cuenta Sintética','0000') $$),'42501',
    'el rol de un negocio no autoriza crear cuentas en otro');
SELECT tests.reset();

SELECT tests.as_backend(NULL);
SELECT is((SELECT count(*)::int FROM public.bank_accounts),0,'backend sin contexto no ve cuentas');
SELECT is((SELECT count(*)::int FROM public.resources),0,'backend sin contexto no ve recursos');
SELECT is((SELECT count(*)::int FROM public.business_hours),0,'backend sin contexto no ve horarios');
SELECT tests.as_backend('a0000000-0000-4000-8000-000000000000');
SELECT is((SELECT count(*)::int FROM public.bank_accounts),1,'backend A solo ve su cuenta');
SELECT is((SELECT count(*)::int FROM public.resources),1,'backend A solo ve su recurso');
SELECT is((SELECT count(*)::int FROM public.business_hours),1,'backend A solo ve su horario');
SELECT throws_ok($$ INSERT INTO public.resources(organization_id,name)
    VALUES('a0000000-0000-4000-8000-000000000000','Recurso Prohibido') $$,
    '42501',NULL,'backend no gana escritura administrativa');
SELECT tests.as_anon();
SELECT throws_ok('SELECT * FROM public.bank_accounts','42501',NULL,'anon sin cuentas');
SELECT throws_ok('SELECT * FROM public.resources','42501',NULL,'anon sin recursos');
SELECT throws_ok('SELECT * FROM public.business_hours','42501',NULL,'anon sin horarios');
SELECT tests.reset();

-- Regresión de estructura: la lectura no evalúa una segunda rama de administración.
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname='public' AND tablename=t
              AND roles @> ARRAY['authenticated'::name] AND cmd IN('SELECT','ALL') AND permissive='PERMISSIVE'),1,
          t||': una sola política permisiva de lectura para authenticated')
FROM unnest(ARRAY['bank_accounts','resources','business_hours']) t;
SELECT * FROM finish();
ROLLBACK;
