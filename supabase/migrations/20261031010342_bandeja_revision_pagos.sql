-- #34: API humana de lectura con RLS, sesión vigente y paginación por cursor.
CREATE VIEW private.payment_review WITH(security_invoker=true,security_barrier=true) AS
SELECT e.id,e.organization_id,e.order_id,o.reference_code,
       e.status,o.status AS order_status,
       e.amount_bs::text AS amount_bs,o.total_bs::text AS total_bs,
       o.deposit_required_bs::text AS deposit_required_bs,o.amount_paid_bs::text AS amount_paid_bs,
       private.payment_due(o.total_bs,o.deposit_required_bs,o.amount_paid_bs)::text AS amount_due_bs,
       left(e.bank_code,64) AS bank_code,left(e.txn_number_normalized,100) AS txn_number_normalized,
       e.txn_at,left(e.beneficiary_name,160) AS beneficiary_name,
       left(e.beneficiary_account_last4,4) AS beneficiary_account_last4,
       e.ocr_confidence::text AS ocr_confidence,
       (SELECT jsonb_object_agg(k,CASE WHEN jsonb_typeof(e.checks->k)='boolean' THEN e.checks->k END)
          FROM unnest(ARRAY['amount','beneficiary','date','transaction','phash','confidence',
                            'transaction_unique','history_complete']) k) AS checks,
       e.created_at,
       CASE WHEN e.storage_path LIKE e.organization_id::text||'/%'
              AND position('..' IN e.storage_path)=0 AND position(chr(92) IN e.storage_path)=0
            THEN left(e.storage_path,512) END AS storage_path,
       e.sha256,e.content_sha256,e.reviewed_by,e.reviewed_at,left(e.review_note,1000) AS review_note
FROM public.payment_evidence e
JOIN public.orders o ON (o.organization_id,o.id)=(e.organization_id,e.order_id)
WHERE (SELECT private.require_human_session());
REVOKE ALL ON private.payment_review FROM PUBLIC,anon,app_backend,service_role;
GRANT SELECT ON private.payment_review TO authenticated;
CREATE INDEX idx_evidence_pending_cursor ON public.payment_evidence(organization_id,created_at DESC,id DESC)
    WHERE status IN('RECEIVED','OCR_DONE','AUTO_CHECK_PASSED','NEEDS_REVIEW');

CREATE FUNCTION public.list_payment_evidence(
    p_limit integer DEFAULT 50,p_before_created_at timestamptz DEFAULT NULL,p_before_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_items jsonb; v_more boolean; v_cursor jsonb;
BEGIN
    PERFORM private.require_human_session();
    PERFORM set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
    IF p_limit IS NULL OR p_limit<1 OR p_limit>100
       OR (p_before_created_at IS NULL)<>(p_before_id IS NULL) THEN
        RAISE EXCEPTION 'Paginación inválida' USING ERRCODE='P0001',HINT='INVALID_PAGE';
    END IF;
    WITH page AS MATERIALIZED (
        SELECT r.* FROM private.payment_review r
        WHERE r.status IN('RECEIVED','OCR_DONE','AUTO_CHECK_PASSED','NEEDS_REVIEW')
          AND (p_before_created_at IS NULL OR (r.created_at,r.id)<(p_before_created_at,p_before_id))
        ORDER BY r.created_at DESC,r.id DESC LIMIT p_limit+1
    ), numbered AS (
        SELECT p.*,row_number() OVER(ORDER BY p.created_at DESC,p.id DESC) AS rn FROM page p
    )
    SELECT coalesce(jsonb_agg(to_jsonb(n)-ARRAY['rn','storage_path','sha256','content_sha256',
                       'reviewed_by','reviewed_at','review_note'] ORDER BY rn) FILTER(WHERE rn<=p_limit),'[]'),
           coalesce(max(rn)>p_limit,false),
           (jsonb_agg(jsonb_build_object('created_at',created_at,'id',id)) FILTER(WHERE rn=p_limit))->0
    INTO v_items,v_more,v_cursor FROM numbered n;
    RETURN jsonb_build_object('items',v_items,'next_cursor',CASE WHEN v_more THEN v_cursor END);
END $$;

CREATE FUNCTION public.get_payment_evidence(p_evidence_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
    PERFORM private.require_human_session();
    PERFORM set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
    SELECT to_jsonb(r) INTO v_result FROM private.payment_review r WHERE r.id=p_evidence_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Evidencia no encontrada' USING ERRCODE='42501',HINT='NOT_FOUND';
    END IF;
    RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.list_payment_evidence(integer,timestamptz,uuid),
                       public.get_payment_evidence(uuid) FROM PUBLIC,anon,app_backend,service_role;
GRANT EXECUTE ON FUNCTION public.list_payment_evidence(integer,timestamptz,uuid),
                          public.get_payment_evidence(uuid) TO authenticated;
