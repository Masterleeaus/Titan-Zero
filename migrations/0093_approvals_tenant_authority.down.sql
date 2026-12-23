-- Preserve the now-enforced tenant boundary on application rollback. Removing
-- RLS or restoring historical owner access could disclose existing approvals;
-- this security repair is intentionally not reversible by an unattended script.
BEGIN;
DO $guard$ BEGIN
 RAISE EXCEPTION 'Approval tenant authority must remain enforced during application rollback' USING ERRCODE='55000';
END $guard$;
COMMIT;
