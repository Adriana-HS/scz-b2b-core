BEGIN;
\ir _fixtures.psql
SELECT no_plan();
\ir _payment_review.psql
SELECT has_view('private','payment_review','Proyección privada de revisión');
SELECT ok(NOT has_table_privilege('app_backend','private.payment_review','SELECT'),'Backend automático sin bandeja humana');
SELECT ok(NOT has_function_privilege('anon','public.list_payment_evidence(integer,timestamptz,uuid)','EXECUTE'),
          'Anon sin API de revisión');
CREATE TEMP TABLE review_page(data jsonb);
GRANT ALL ON review_page TO authenticated;
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
INSERT INTO review_page VALUES(public.list_payment_evidence(1));
SELECT is(jsonb_array_length(data->'items'),1,'Página acotada') FROM review_page;
SELECT is(data->'items'->0->>'id','ee000000-0000-4000-8000-000000000342','Desempate estable por UUID') FROM review_page;
SELECT is(jsonb_typeof(data->'items'->0->'amount_bs'),'string','Dinero de la API como texto exacto') FROM review_page;
SELECT ok(NOT(data->'items'->0 ? 'storage_path') AND NOT(data->'items'->0 ? 'ocr_raw'),
          'Listado mínimo sin media ni OCR libre') FROM review_page;
SELECT is(public.list_payment_evidence(1,(data->'next_cursor'->>'created_at')::timestamptz,
        (data->'next_cursor'->>'id')::uuid)->'items'->0->>'id',
        'ee000000-0000-4000-8000-000000000341','Cursor siguiente sin repetir ni saltar') FROM review_page;
SELECT throws_like($$ SELECT public.list_payment_evidence(101) $$,'%Paginación%','Límite máximo aplicado en SQL');
SELECT throws_like($$ SELECT public.list_payment_evidence(10,now(),NULL) $$,'%Paginación%','Cursor incompleto rechazado');
SELECT tests.as_user('b1000000-0000-4000-8000-000000000001','aal2');
SELECT is(jsonb_array_length(public.list_payment_evidence()->'items'),0,'Otro tenant no ve evidencias');
SELECT throws_like($$ SELECT public.get_payment_evidence('ee000000-0000-4000-8000-000000000341') $$,
                  '%Evidencia no encontrada%','Detalle ajeno indistinguible de inexistente');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000003','aal2');
SELECT is(jsonb_array_length(public.list_payment_evidence()->'items'),2,'AUDITOR tiene solo lectura');
SELECT throws_like($$ SELECT public.reject_payment_evidence('ee000000-0000-4000-8000-000000000342',
                  'REJECTED_OTHER','Prueba') $$,'%Evidencia no encontrada%','AUDITOR no rechaza');
SELECT tests.as_user('a1000000-0000-4000-8000-000000000002','aal1');
SELECT is(public.reject_payment_evidence('ee000000-0000-4000-8000-000000000342','REJECTED_OTHER','Prueba')::text,
          'AWAITING_PAYMENT','STAFF rechaza sin mover dinero ni requerir MFA de aprobación');
SELECT tests.reset();
DELETE FROM auth.sessions WHERE id='a1000000-0000-4000-8000-000000000001';
SELECT tests.as_user('a1000000-0000-4000-8000-000000000001','aal2');
SELECT throws_like($$ SELECT public.list_payment_evidence() $$,'%Sesión humana%','Sesión revocada no lee');
SELECT tests.reset();
SELECT * FROM finish();
ROLLBACK;
