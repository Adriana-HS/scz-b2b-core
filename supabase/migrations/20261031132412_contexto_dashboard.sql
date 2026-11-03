-- #38 / ADR-0022: sesión viva y MFA también en la Data API, no solo en la UI.
CREATE FUNCTION private.dashboard_access_ready()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM private.require_human_session();
    IF coalesce(auth.jwt()->>'aal','') = 'aal2' THEN RETURN true; END IF;
    RETURN NOT EXISTS (
        SELECT 1 FROM public.organization_members m
        JOIN public.organizations o ON o.id=m.organization_id
        WHERE m.user_id=auth.uid() AND m.role IN ('OWNER','ADMIN')
          AND o.is_active AND o.deleted_at IS NULL
    ) AND NOT EXISTS (
        SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=auth.uid() AND f.status='verified'
    );
END $$;
REVOKE ALL ON FUNCTION private.dashboard_access_ready() FROM PUBLIC,anon,app_backend,service_role;
GRANT EXECUTE ON FUNCTION private.dashboard_access_ready() TO authenticated;

-- Excepción mínima de bootstrap: el usuario obtiene SOLO sus roles y nombres de
-- negocios activos antes de configurar/verificar MFA. Sin tenant ni actor externo.
CREATE FUNCTION private.dashboard_identity()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_memberships jsonb;
BEGIN
    PERFORM private.require_human_session();
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'organization_id',m.organization_id,'organization_name',left(o.name,200),'role',m.role)
        ORDER BY o.name,m.organization_id),'[]'::jsonb)
    INTO v_memberships FROM public.organization_members m
    JOIN public.organizations o ON o.id=m.organization_id
    WHERE m.user_id=auth.uid() AND o.is_active AND o.deleted_at IS NULL;
    RETURN jsonb_build_object('aal',CASE WHEN auth.jwt()->>'aal'='aal2' THEN 'aal2' ELSE 'aal1' END,
                              'memberships',v_memberships);
END $$;
REVOKE ALL ON FUNCTION private.dashboard_identity() FROM PUBLIC,anon,app_backend,service_role;
GRANT EXECUTE ON FUNCTION private.dashboard_identity() TO authenticated;

CREATE FUNCTION public.dashboard_context()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    PERFORM set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
    RETURN private.dashboard_identity();
END $$;
REVOKE ALL ON FUNCTION public.dashboard_context() FROM PUBLIC,anon,app_backend,service_role;
GRANT EXECUTE ON FUNCTION public.dashboard_context() TO authenticated;

-- La condición restrictiva se combina mediante AND con TODAS las políticas
-- permisivas existentes. No amplía ningún rol ni toca la ruta app_backend/UoW.
-- SELECT escalar permite un InitPlan por sentencia, no una consulta por fila.
DO $$
DECLARE r record;
BEGIN
    FOR r IN SELECT n.nspname,c.relname FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p') AND (
            (n.nspname IN ('public','private') AND EXISTS (
                SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
                  AND a.attname='organization_id' AND a.attnum>0 AND NOT a.attisdropped))
            OR (n.nspname='public' AND c.relname IN ('organizations','profiles'))
            OR (n.nspname='storage' AND c.relname='objects'))
    LOOP
        EXECUTE format('CREATE POLICY dashboard_session ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated
            USING ((SELECT private.dashboard_access_ready()))
            WITH CHECK ((SELECT private.dashboard_access_ready()))',r.nspname,r.relname);
    END LOOP;
END $$;

-- La RPC DEFINER de rechazo también respeta el requisito de acceso de RF-40.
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
    IF NOT private.dashboard_access_ready() THEN
        RAISE EXCEPTION 'Completa MFA para acceder' USING ERRCODE='42501',HINT='MFA_REQUIRED';
    END IF;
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
