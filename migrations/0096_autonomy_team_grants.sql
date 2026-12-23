-- #931 / #489: owner-reviewed autonomy grants for Agent Team customer emails, and their use at dispatch.
-- Owner decision, 23 December 2026: a grant lasts at most 30 days or 50 emails, whichever comes first; the owner can
-- grant less or revoke at any time. The grant record and revoke functions from 0087 are granted to desk_app for the
-- owner-only routes; both recheck the live owner. consume_autonomy_grant is the only way a send can use a grant: it
-- rechecks the recorded grant, its expiry, the current constraints, the owner and the active supervision period, and
-- counts one use per call key under the scope lock; the last use closes the grant. Outgoing money is outside earned autonomy and is never covered.
-- Every statement is safe to re-run.
BEGIN;
DO $guard$ BEGIN
 IF to_regclass('public.autonomy_reviewed_grants') IS NULL THEN
  RAISE EXCEPTION 'Team autonomy grants require migration 0087';
 END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS public.autonomy_grant_uses (
 company_id uuid NOT NULL, domain text NOT NULL, action text NOT NULL, risk text NOT NULL, policy_revision text NOT NULL,
 grant_id text NOT NULL,
 use_key text NOT NULL CHECK (use_key ~ '^[0-9a-f]{64}$'),
 used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (company_id, domain, action, risk, policy_revision, grant_id, use_key),
 FOREIGN KEY (company_id, domain, action, risk, policy_revision, grant_id)
  REFERENCES public.autonomy_reviewed_grants(company_id, domain, action, risk, policy_revision, grant_id)
);
ALTER TABLE public.autonomy_grant_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.autonomy_grant_uses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS autonomy_grant_uses_tenant ON public.autonomy_grant_uses;
CREATE POLICY autonomy_grant_uses_tenant ON public.autonomy_grant_uses
 USING (company_id=nullif(current_setting('app.company_id',true),'')::uuid)
 WITH CHECK (company_id=nullif(current_setting('app.company_id',true),'')::uuid);
REVOKE ALL ON public.autonomy_grant_uses FROM PUBLIC, desk_app;
GRANT SELECT ON public.autonomy_grant_uses TO desk_app;

-- Returns the grant id when this call may proceed under a current grant ('duplicate' calls reuse their use), or NULL.
CREATE OR REPLACE FUNCTION public.consume_autonomy_grant(p_company uuid,p_domain text,p_action text,p_risk text,p_policy text,
 p_constraints text,p_use text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE g public.autonomy_reviewed_grants%ROWTYPE; used integer;
BEGIN
 IF p_company IS DISTINCT FROM nullif(current_setting('app.company_id',true),'')::uuid THEN RAISE EXCEPTION 'Tenant mismatch' USING ERRCODE='42501'; END IF;
 IF p_use IS NULL OR p_use !~ '^[0-9a-f]{64}$' OR p_constraints IS NULL OR p_constraints !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'Invalid grant use' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_company,p_domain,p_action,p_risk,p_policy)::text,931));
 -- A retry of a call that already took the last use may go on, unless the owner revoked the grant or it expired.
 SELECT r.* INTO g FROM public.autonomy_grant_uses u JOIN public.autonomy_reviewed_grants r
   ON r.company_id=u.company_id AND r.domain=u.domain AND r.action=u.action AND r.risk=u.risk AND r.policy_revision=u.policy_revision AND r.grant_id=u.grant_id
  WHERE u.company_id=p_company AND u.domain=p_domain AND u.action=p_action AND u.risk=p_risk AND u.policy_revision=p_policy AND u.use_key=p_use
    AND r.revocation_reason='used_up' AND r.expires_at>clock_timestamp() AND r.constraints_digest=p_constraints;
 IF FOUND THEN RETURN g.grant_id; END IF;
 SELECT * INTO g FROM public.autonomy_reviewed_grants
  WHERE company_id=p_company AND domain=p_domain AND action=p_action AND risk=p_risk AND policy_revision=p_policy
    AND status='recorded' AND expires_at>clock_timestamp() AND constraints_digest=p_constraints
  FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF public.business_actor_role(p_company,g.owner_id) IS DISTINCT FROM 'owner' THEN RETURN NULL; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.autonomy_supervision_epochs WHERE company_id=p_company AND domain=p_domain AND action=p_action
   AND risk=p_risk AND policy_revision=p_policy AND epoch_id=g.epoch_id AND status='active') THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM public.autonomy_grant_uses WHERE company_id=p_company AND domain=p_domain AND action=p_action
   AND risk=p_risk AND policy_revision=p_policy AND grant_id=g.grant_id AND use_key=p_use) THEN RETURN g.grant_id; END IF;
 SELECT count(*) INTO used FROM public.autonomy_grant_uses WHERE company_id=p_company AND domain=p_domain AND action=p_action
   AND risk=p_risk AND policy_revision=p_policy AND grant_id=g.grant_id;
 IF used>=g.max_actions THEN RETURN NULL; END IF;
 INSERT INTO public.autonomy_grant_uses(company_id,domain,action,risk,policy_revision,grant_id,use_key)
  VALUES(p_company,p_domain,p_action,p_risk,p_policy,g.grant_id,p_use);
 -- The last use closes the grant, so the owner can review the evidence and grant again.
 IF used+1>=g.max_actions THEN
  UPDATE public.autonomy_reviewed_grants SET status='revoked',revoked_at=clock_timestamp(),revoked_by='system:limit',revocation_reason='used_up'
   WHERE company_id=p_company AND domain=p_domain AND action=p_action AND risk=p_risk AND policy_revision=p_policy AND grant_id=g.grant_id;
 END IF;
 RETURN g.grant_id;
END $fn$;
REVOKE ALL ON FUNCTION public.consume_autonomy_grant(uuid,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_autonomy_grant(uuid,text,text,text,text,text,text) TO desk_app;
GRANT EXECUTE ON FUNCTION public.record_reviewed_autonomy_grant(uuid,text,text,text,text,text,text,text,text,text,text,integer,timestamptz) TO desk_app;
GRANT EXECUTE ON FUNCTION public.revoke_reviewed_autonomy_grant(uuid,text,text,text,text,text,text) TO desk_app;
COMMIT;
