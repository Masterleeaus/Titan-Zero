BEGIN;
-- Serialize the evidence guard with concurrent writes before dropping any table.
LOCK TABLE public.workforce_team_morning_brief_settings, public.workforce_team_morning_brief_slots IN ACCESS EXCLUSIVE MODE;
-- Do not erase owner activation or replay evidence.
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM public.workforce_team_morning_brief_settings) OR EXISTS (SELECT 1 FROM public.workforce_team_morning_brief_slots) THEN
  RAISE EXCEPTION 'Team brief activation or slot evidence exists' USING ERRCODE='55000';
 END IF;
END $guard$;
DROP TABLE IF EXISTS public.workforce_team_morning_brief_slots;
DROP TABLE IF EXISTS public.workforce_team_morning_brief_settings;
COMMIT;
