-- #34: sesión humana vigente y finitud monetaria en la revisión de pagos.
-- Se conservan firmas de las RPC, FSM y MFA. Ninguna escritura del backend en payments.
CREATE FUNCTION private.numeric_is_finite(p_value numeric)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT p_value IS NULL OR p_value NOT IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)
$$;
REVOKE ALL ON FUNCTION private.numeric_is_finite(numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.numeric_is_finite(numeric) TO app_backend,authenticated;

-- Los CHECK >=0 de PostgreSQL admiten NaN. Proteger todas las columnas numeric del
-- modelo financiero actual, incluidos precios, IVA, TC y porcentajes. No reescribir historia:
-- si hubiera un valor inválido previo, la migración aborta para conciliación humana.
DO $$
DECLARE r record;
BEGIN
    FOR r IN SELECT c.relname,a.attname FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
          AND a.atttypid='numeric'::regtype
    LOOP
        EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (private.numeric_is_finite(%I))',
                       r.relname,'finite_'||r.attname,r.attname);
    END LOOP;
END $$;

CREATE FUNCTION private.require_human_session()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_session uuid;
BEGIN
    IF auth.uid() IS NULL OR coalesce(auth.jwt()->>'role','')<>'authenticated'
       OR coalesce(auth.jwt()->>'is_anonymous','false')<>'false'
       OR coalesce(auth.jwt()->>'session_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN
        RAISE EXCEPTION 'Sesión humana no válida' USING ERRCODE='42501',HINT='AUTH_REQUIRED';
    END IF;
    v_session := (auth.jwt()->>'session_id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM auth.sessions s JOIN auth.users u ON u.id=s.user_id
                  WHERE s.id=v_session AND s.user_id=auth.uid()
                    AND (s.not_after IS NULL OR s.not_after>now())
                    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())) THEN
        RAISE EXCEPTION 'Sesión humana no vigente' USING ERRCODE='42501',HINT='AUTH_REQUIRED';
    END IF;
    RETURN true;
END $$;
REVOKE ALL ON FUNCTION private.require_human_session() FROM PUBLIC,anon,app_backend,service_role;
GRANT EXECUTE ON FUNCTION private.require_human_session() TO authenticated;

-- A continuación se reemplazan las RPC hacia adelante conservando el algoritmo de
-- las migraciones 09/06, con sesión vigente, filtro de membresía antes del lock y NaN rechazado.
CREATE OR REPLACE FUNCTION public.approve_payment_evidence(
    p_evidence_id uuid,
    p_amount_bs   numeric DEFAULT NULL,
    p_note        text DEFAULT NULL
)
RETURNS public.order_status
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid    uuid := auth.uid();
    v_ev     public.payment_evidence%ROWTYPE;
    v_amount numeric(12,2);
    v_status public.order_status;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Requiere sesión' USING ERRCODE = '42501', HINT = 'AUTH_REQUIRED';
    END IF;
    PERFORM set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
    -- Antes de leer nada: sin segundo factor no hay aprobación (sin excepciones por tenant)
    IF coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
        RAISE EXCEPTION 'Aprobar pagos requiere MFA' USING ERRCODE = '42501', HINT = 'MFA_REQUIRED';
    END IF;
    PERFORM private.require_human_session();
    SELECT * INTO v_ev FROM public.payment_evidence WHERE id = p_evidence_id
      AND organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')) FOR UPDATE;
    IF NOT FOUND OR v_ev.organization_id NOT IN (SELECT private.user_org_ids('{OWNER,ADMIN}')) THEN
        RAISE EXCEPTION 'Evidencia no encontrada' USING ERRCODE = '42501', HINT = 'NOT_FOUND';
    END IF;
    IF v_ev.status NOT IN ('AUTO_CHECK_PASSED', 'NEEDS_REVIEW') THEN
        RAISE EXCEPTION 'Evidencia en estado %', v_ev.status USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
    END IF;
    IF p_note IS NOT NULL AND length(p_note)>1000 THEN
        RAISE EXCEPTION 'Motivo demasiado largo' USING ERRCODE='P0001',HINT='INVALID_REJECTION';
    END IF;
    IF p_amount_bs IS NOT NULL AND (
        NOT private.numeric_is_finite(p_amount_bs) OR p_amount_bs<=0 OR p_amount_bs>9999999999.99
        OR p_amount_bs<>round(p_amount_bs,2)) THEN
        RAISE EXCEPTION 'Monto inválido' USING ERRCODE='P0001',HINT='INVALID_AMOUNT';
    END IF;
    v_amount := coalesce(p_amount_bs, v_ev.amount_bs);
    IF v_amount IS NULL OR v_amount <= 0 OR NOT private.numeric_is_finite(v_amount) THEN
        RAISE EXCEPTION 'Monto inválido' USING ERRCODE = 'P0001', HINT = 'INVALID_AMOUNT';
    END IF;

    UPDATE public.payment_evidence
       SET status = 'APPROVED', reviewed_by = v_uid, reviewed_at = now(), review_note = p_note
     WHERE id = v_ev.id;

    INSERT INTO public.payments (organization_id, order_id, evidence_id, channel, amount_bs,
                                 bank_code, txn_number, confirmed_via, confirmed_by)
    VALUES (v_ev.organization_id, v_ev.order_id, v_ev.id, v_ev.channel, v_amount,
            v_ev.bank_code, v_ev.txn_number_normalized, 'HUMAN', v_uid);

    -- Pago parcial sin otras evidencias pendientes: vuelve a esperar pago
    UPDATE public.orders o SET status = 'AWAITING_PAYMENT'
    WHERE o.id = v_ev.order_id AND o.organization_id = v_ev.organization_id
      AND o.status = 'PAYMENT_REVIEW'
      AND NOT EXISTS (SELECT 1 FROM public.payment_evidence e
                      WHERE e.order_id = o.id AND e.status IN ('RECEIVED', 'OCR_DONE', 'AUTO_CHECK_PASSED', 'NEEDS_REVIEW'));

    SELECT status INTO v_status FROM public.orders WHERE id = v_ev.order_id;
    RETURN v_status;
END
$$;

CREATE OR REPLACE FUNCTION public.reject_payment_evidence(
    p_evidence_id uuid,
    p_status      public.evidence_status,
    p_note        text
)
RETURNS public.order_status
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ev     public.payment_evidence%ROWTYPE;
    v_status public.order_status;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Requiere sesión' USING ERRCODE = '42501', HINT = 'AUTH_REQUIRED';
    END IF;
    PERFORM set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
    IF p_status NOT IN ('REJECTED_DUPLICATE', 'REJECTED_MISMATCH', 'REJECTED_FRAUD', 'REJECTED_OTHER')
       OR length(trim(coalesce(p_note, ''))) < 3 OR length(p_note)>1000 THEN
        RAISE EXCEPTION 'Estado de rechazo o motivo inválido' USING ERRCODE = 'P0001', HINT = 'INVALID_REJECTION';
    END IF;
    PERFORM private.require_human_session();
    SELECT * INTO v_ev FROM public.payment_evidence WHERE id = p_evidence_id
      AND organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN,STAFF}')) FOR UPDATE;
    IF NOT FOUND OR v_ev.organization_id NOT IN (SELECT private.user_org_ids('{OWNER,ADMIN,STAFF}')) THEN
        RAISE EXCEPTION 'Evidencia no encontrada' USING ERRCODE = '42501', HINT = 'NOT_FOUND';
    END IF;
    IF v_ev.status NOT IN ('RECEIVED', 'OCR_DONE', 'AUTO_CHECK_PASSED', 'NEEDS_REVIEW') THEN
        RAISE EXCEPTION 'Evidencia en estado %', v_ev.status USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
    END IF;

    UPDATE public.payment_evidence
       SET status = p_status, reviewed_by = auth.uid(), reviewed_at = now(), review_note = p_note
     WHERE id = v_ev.id;

    UPDATE public.orders o SET status = 'AWAITING_PAYMENT'
    WHERE o.id = v_ev.order_id AND o.organization_id = v_ev.organization_id
      AND o.status = 'PAYMENT_REVIEW'
      AND NOT EXISTS (SELECT 1 FROM public.payment_evidence e
                      WHERE e.order_id = o.id AND e.status IN ('RECEIVED', 'OCR_DONE', 'AUTO_CHECK_PASSED', 'NEEDS_REVIEW'));

    SELECT status INTO v_status FROM public.orders WHERE id = v_ev.order_id;
    RETURN v_status;
END
$$;
