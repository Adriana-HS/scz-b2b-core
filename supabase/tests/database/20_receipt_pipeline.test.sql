BEGIN;
\ir _fixtures.psql
SELECT no_plan();
SELECT has_column('public', 'payment_evidence', 'source_message_id', 'Evidencia ligada al mensaje original');
SELECT is(private.payment_due(100, 30, 0), 30::numeric, 'Negocio pide adelanto');
SELECT is(private.payment_due(100, 100, 0), 100::numeric, 'Negocio pide pago completo');
SELECT is(private.payment_due(100, 30, 10), 20::numeric, 'Parcial del adelanto');
SELECT is(private.payment_due(100, 30, 30), 70::numeric, 'Adelanto cubierto: saldo');
SELECT is(private.payment_due(100, 0, 0), 100::numeric, 'Sin adelanto configurado: saldo total');
SELECT is(private.payment_due(100, 30, 120), 0::numeric, 'Sin deuda negativa');
SELECT is(private.canonical_bank('Banco Nacional de Bolivia'), 'BNB', 'Alias normalizado BNB');
SELECT is(private.canonical_txn(' 000-123 '), '123', 'Ceros y separadores');
SELECT is(private.canonical_txn('00A-123'), '00A123', 'Ceros alfanuméricos conservados');
SELECT ok(NOT has_function_privilege('anon', 'private.payment_due(numeric,numeric,numeric)', 'EXECUTE'),
          'Anon sin funciones del pipeline');
SELECT ok(NOT has_column_privilege('app_backend','public.payment_evidence','source_message_id','UPDATE'),
          'Backend no cambia el origen');
SELECT tests.as_backend('a0000000-0000-4000-8000-000000000000');
SELECT is((SELECT count(*)::int FROM public.payment_evidence), 0, 'Sin evidencias ajenas visibles');
SELECT tests.reset();
CREATE TEMP TABLE receipt_order (id uuid);
GRANT ALL ON receipt_order TO app_backend;
SELECT tests.as_backend('a0000000-0000-4000-8000-000000000000');
INSERT INTO receipt_order SELECT order_id FROM public.create_quote(
    'cc000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
    '[{"item_id":"ca000000-0000-4000-8000-000000000003","quantity":1}]');
INSERT INTO public.messages (organization_id,conversation_id,direction,sender,msg_type,wa_message_id)
VALUES ('a0000000-0000-4000-8000-000000000000','c0000000-0000-4000-8000-00000000000a',
        'IN','CUSTOMER','image','receipt-synthetic-source');
SELECT lives_ok($$
    INSERT INTO public.payment_evidence(id,organization_id,order_id,customer_id,channel,source_message_id,
        content_sha256,storage_path,bank_code,txn_number_normalized,status)
    VALUES('ee000000-0000-4000-8000-000000000020','a0000000-0000-4000-8000-000000000000',
        (SELECT id FROM receipt_order),'cc000000-0000-4000-8000-00000000000a','QR_STATIC_RECEIPT',
        (SELECT id FROM public.messages WHERE wa_message_id='receipt-synthetic-source'),repeat('a',64),
        'a0000000-0000-4000-8000-000000000000/evidence/ee000000-0000-4000-8000-000000000020.jpg',
        'BNB','000-123456','NEEDS_REVIEW')
$$, 'Fuente, cliente, orden y ruta pertenecen al mismo negocio');
SELECT tests.reset();
SELECT throws_like($$ UPDATE public.payment_evidence SET source_message_id=NULL
    WHERE id='ee000000-0000-4000-8000-000000000020' $$, '%inmutable%', 'Origen inmutable también para mantenimiento');
SELECT throws_like($$ UPDATE public.payment_evidence SET storage_path='otro-tenant/captura.jpg'
    WHERE id='ee000000-0000-4000-8000-000000000020' $$, '%Ruta%', 'Ruta no puede moverse a otro negocio');
INSERT INTO public.orders(id,organization_id,customer_id,kind,reference_code)
VALUES('bb000000-0000-4000-8000-000000000020','b0000000-0000-4000-8000-000000000000',
       'cc000000-0000-4000-8000-00000000000b','SALE','PIPELINE-B');
SELECT tests.as_backend('b0000000-0000-4000-8000-000000000000');
SELECT is((SELECT count(*)::int FROM public.payment_evidence),0,'RLS oculta evidencia A al negocio B');
SELECT throws_like($$
    INSERT INTO public.payment_evidence(organization_id,order_id,customer_id,channel,bank_code,
                                       txn_number_normalized,status)
    VALUES('b0000000-0000-4000-8000-000000000000','bb000000-0000-4000-8000-000000000020',
           'cc000000-0000-4000-8000-00000000000b','QR_STATIC_RECEIPT','Banco Nacional de Bolivia',
           '123456','NEEDS_REVIEW')
$$,'%uq_evidence_canonical_txn%','Alias y ceros no eluden unicidad global');
SELECT lives_ok($$
    INSERT INTO public.payment_evidence(organization_id,order_id,customer_id,channel,bank_code,
                                       txn_number_normalized,status)
    VALUES('b0000000-0000-4000-8000-000000000000','bb000000-0000-4000-8000-000000000020',
           'cc000000-0000-4000-8000-00000000000b','QR_STATIC_RECEIPT','Banco Nacional de Bolivia',
           '123456','REJECTED_DUPLICATE')
$$,'Se registra el intento duplicado sin exponer la evidencia original');
SELECT tests.as_backend(NULL);
SELECT is((SELECT count(*)::int FROM public.payment_evidence),0,'Sin contexto no hay evidencias visibles');
SELECT tests.reset();
SELECT * FROM finish();
ROLLBACK;
