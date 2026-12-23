// 0076 is shipped and journalled. Preserve original SQL bytes. A non-superuser
// table owner cannot backfill under FORCE RLS with row_security=off, even though
// the owner can perform DDL. Scope the ownership exception to the existing
// migration transaction and lock; restore exactly the pre-existing FORCE state.
import { createHash } from "node:crypto";

const ORIGINAL_SHA256 = "cc0f740e52ce33f500d448ff05a5631035886fe1877f8e2d5a8952ec8aaa2d35";

export function ownerSafeBudgetPool0076(source) {
  if (createHash("sha256").update(source).digest("hex") !== ORIGINAL_SHA256) {
    throw new Error("0076 journal SQL does not match the owner-safe migration contract");
  }
  return source.replace("SET LOCAL row_security = off;", `SET LOCAL row_security = off;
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
END $budget_force_before$;`).replace(/COMMIT;\s*$/, `DO $budget_force_after$
BEGIN
 IF current_setting('titan.restore_budget_force_0076', true) = 'true' THEN
  ALTER TABLE public.workforce_model_budget FORCE ROW LEVEL SECURITY;
 END IF;
END $budget_force_after$;
COMMIT;
`);
}
