-- #31: identidad del intento, cálculo del saldo en BD y unicidad canónica global.
-- No cambia migraciones previas ni concede escritura en payments.
ALTER TABLE public.messages ADD CONSTRAINT messages_org_id_key UNIQUE (organization_id, id);
ALTER TABLE public.payment_evidence
    ADD COLUMN source_message_id bigint,
    ADD COLUMN content_sha256 text CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT evidence_content_required CHECK (source_message_id IS NULL OR content_sha256 IS NOT NULL),
    ADD CONSTRAINT evidence_source_fkey FOREIGN KEY (organization_id, source_message_id)
        REFERENCES public.messages (organization_id, id) ON DELETE RESTRICT,
    ADD CONSTRAINT evidence_source_key UNIQUE (organization_id, source_message_id);

CREATE FUNCTION private.payment_due(p_total numeric, p_deposit numeric, p_paid numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT greatest(0, CASE WHEN p_deposit > p_paid THEN p_deposit - p_paid ELSE p_total - p_paid END)
$$;

CREATE FUNCTION private.canonical_bank(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT CASE v WHEN 'BANCONACIONALDEBOLIVIA' THEN 'BNB'
                  WHEN 'BANCOBCP' THEN 'BCP'
                  WHEN 'BANCOCREDITODEBOLIVIA' THEN 'BCP'
                  ELSE nullif(v, '') END
    FROM (SELECT upper(regexp_replace(p_value COLLATE "C", '[^a-zA-Z0-9]', '', 'g')) v) s
$$;
CREATE FUNCTION private.canonical_txn(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT CASE WHEN v ~ '^[0-9]+$' THEN coalesce(nullif(ltrim(v, '0'), ''), '0') ELSE nullif(v, '') END
    FROM (SELECT upper(regexp_replace(p_value COLLATE "C", '[^a-zA-Z0-9]', '', 'g')) v) s
$$;
REVOKE ALL ON FUNCTION private.payment_due(numeric,numeric,numeric), private.canonical_bank(text),
                       private.canonical_txn(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.payment_due(numeric,numeric,numeric), private.canonical_bank(text),
                          private.canonical_txn(text) TO app_backend, authenticated;

-- Si hay colisiones históricas, abortar la migración para revisión humana: no borrar evidencias.
CREATE UNIQUE INDEX uq_evidence_canonical_txn ON public.payment_evidence
    (private.canonical_bank(bank_code), private.canonical_txn(txn_number_normalized))
    WHERE txn_number_normalized IS NOT NULL
      AND status IN ('AUTO_CHECK_PASSED', 'NEEDS_REVIEW', 'APPROVED');
CREATE INDEX idx_evidence_phash_recent ON public.payment_evidence (organization_id, created_at DESC, id)
    WHERE phash IS NOT NULL;

CREATE FUNCTION private.tg_evidence_source_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW.source_message_id, NEW.content_sha256)
        IS DISTINCT FROM (OLD.source_message_id, OLD.content_sha256) THEN
        RAISE EXCEPTION 'El mensaje original es inmutable'
            USING ERRCODE = 'P0001', HINT = 'EVIDENCE_IMMUTABLE';
    END IF;
    IF NEW.source_message_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.messages m
        JOIN public.conversations c ON (c.organization_id, c.id) = (m.organization_id, m.conversation_id)
        JOIN public.orders o ON (o.organization_id, o.id) = (NEW.organization_id, NEW.order_id)
        WHERE (m.organization_id, m.id) = (NEW.organization_id, NEW.source_message_id)
          AND m.direction = 'IN' AND m.sender = 'CUSTOMER' AND m.msg_type = 'image'
          AND c.customer_id = NEW.customer_id AND o.customer_id = NEW.customer_id
          AND o.conversation_id = c.id
    ) THEN
        RAISE EXCEPTION 'Origen del comprobante no válido'
            USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
    END IF;
    IF NEW.source_message_id IS NOT NULL AND (
        NEW.storage_path IS NULL
        OR NEW.storage_path <> NEW.organization_id::text || '/evidence/' || NEW.id::text || '.jpg'
    ) THEN
        RAISE EXCEPTION 'Ruta de evidencia no válida'
            USING ERRCODE = 'P0001', HINT = 'INVALID_STATE';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.tg_evidence_source_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_evidence_source_guard BEFORE INSERT OR UPDATE ON public.payment_evidence
    FOR EACH ROW EXECUTE FUNCTION private.tg_evidence_source_guard();
