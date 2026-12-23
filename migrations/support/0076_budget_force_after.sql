DO $budget_force_after$
BEGIN
 IF current_setting('titan.restore_budget_force_0076', true) = 'true' THEN
  ALTER TABLE public.workforce_model_budget FORCE ROW LEVEL SECURITY;
 END IF;
END $budget_force_after$;
COMMIT;
