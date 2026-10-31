-- #112: conservar autorización y eliminar lecturas permisivas redundantes.
-- Mantiene RLS habilitada, grants, funciones, datos y privilegios del backend.
-- OWNER/ADMIN ya están incluidos en tenant_member_select: la rama SELECT de
-- estas políticas ALL no amplía el conjunto visible. Se separan solo sus comandos.
DROP POLICY bank_admin_write ON public.bank_accounts;
CREATE POLICY bank_admin_insert ON public.bank_accounts FOR INSERT TO authenticated
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
                AND (SELECT auth.jwt())->>'aal'='aal2');
CREATE POLICY bank_admin_update ON public.bank_accounts FOR UPDATE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
           AND (SELECT auth.jwt())->>'aal'='aal2')
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
                AND (SELECT auth.jwt())->>'aal'='aal2');
CREATE POLICY bank_admin_delete ON public.bank_accounts FOR DELETE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
           AND (SELECT auth.jwt())->>'aal'='aal2');

DROP POLICY resources_admin_write ON public.resources;
CREATE POLICY resources_admin_insert ON public.resources FOR INSERT TO authenticated
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));
CREATE POLICY resources_admin_update ON public.resources FOR UPDATE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')))
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));
CREATE POLICY resources_admin_delete ON public.resources FOR DELETE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));

DROP POLICY hours_admin_write ON public.business_hours;
CREATE POLICY hours_admin_insert ON public.business_hours FOR INSERT TO authenticated
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));
CREATE POLICY hours_admin_update ON public.business_hours FOR UPDATE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')))
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));
CREATE POLICY hours_admin_delete ON public.business_hours FOR DELETE TO authenticated
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}')));

-- Los seis avisos auth_rls_initplan eran falsos positivos: (SELECT auth.jwt()->>'aal')
-- ya producía InitPlan. Normalizar a (SELECT auth.jwt())->>'aal' evita el falso aviso
-- del analizador textual sin atribuir una mejora de rendimiento a esta parte.
ALTER POLICY org_admin_update ON public.organizations
    USING (id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
           AND (SELECT auth.jwt())->>'aal'='aal2')
    WITH CHECK (id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
                AND (SELECT auth.jwt())->>'aal'='aal2');
ALTER POLICY members_owner_insert ON public.organization_members
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER}'))
                AND (SELECT auth.jwt())->>'aal'='aal2');
ALTER POLICY members_owner_update ON public.organization_members
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER}'))
           AND user_id<>(SELECT auth.uid()) AND (SELECT auth.jwt())->>'aal'='aal2')
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER}'))
                AND (SELECT auth.jwt())->>'aal'='aal2');
ALTER POLICY members_owner_delete ON public.organization_members
    USING (organization_id IN (SELECT private.user_org_ids('{OWNER}'))
           AND user_id<>(SELECT auth.uid()) AND (SELECT auth.jwt())->>'aal'='aal2');
ALTER POLICY fx_admin_insert ON public.exchange_rates
    WITH CHECK (organization_id IN (SELECT private.user_org_ids('{OWNER,ADMIN}'))
                AND created_by=(SELECT auth.uid()) AND (SELECT auth.jwt())->>'aal'='aal2');
