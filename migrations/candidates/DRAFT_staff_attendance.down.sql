-- Destructive rollback is for disposable test databases only.
BEGIN;
DO $guard$ BEGIN
 IF (to_regclass('public.staff_attendance_events') IS NOT NULL AND EXISTS(SELECT 1 FROM public.staff_attendance_events)) OR (to_regclass('public.staff_attendance_sessions') IS NOT NULL AND EXISTS(SELECT 1 FROM public.staff_attendance_sessions)) THEN RAISE EXCEPTION 'Attendance evidence exists; destructive rollback prohibited'; END IF;
END $guard$;
DROP TABLE IF EXISTS public.staff_attendance_events;
DROP TABLE IF EXISTS public.staff_attendance_sessions;
DROP FUNCTION IF EXISTS public.reject_attendance_event_mutation();
DROP FUNCTION IF EXISTS public.guard_staff_attendance_overlap();
DROP FUNCTION IF EXISTS public.require_staff_attendance_event();
DROP FUNCTION IF EXISTS public.guard_staff_attendance_event();
COMMIT;

