SET LOCAL row_security = off;
LOCK TABLE public.workforce_model_budget IN ACCESS EXCLUSIVE MODE;
DO $budget_force_before$
DECLARE was_forced boolean; table_owner oid; bypass boolean;
BEGIN
 SELECT relforcerowsecurity, relowner INTO STRICT was_forced, table_owner
 FROM pg_class WHERE oid = 'public.workforce_model_budget'::regclass;
 SELECT rolsuper OR rolbypassrls INTO STRICT bypass FROM pg_roles WHERE rolname = current_user;
 PERFORM set_config('titan.restore_budget_force_0076', 'false', true);
 IF was_forced AND NOT bypass THEN
  IF NOT pg_has_role(current_user, table_owner, 'USAGE') THEN
   RAISE EXCEPTION '0076 requires the budget table owner or a migration role permitted to bypass RLS';
  END IF;
  ALTER TABLE public.workforce_model_budget NO FORCE ROW LEVEL SECURITY;
  PERFORM set_config('titan.restore_budget_force_0076', 'true', true);
 END IF;
END $budget_force_before$;