-- Keep the existing booking -> job -> visit sync and close its assigned-visit overlap gap.
-- The safe migration runner supplies the transaction; do not commit it here.
CREATE OR REPLACE FUNCTION public.guard_booking_linked_visit_overlap() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE linked_job uuid; linked_visit uuid; v public.visits%ROWTYPE;
BEGIN
 SELECT q.work_order_id,q.booking_visit_id INTO linked_job,linked_visit
 FROM public.estimates q WHERE q.company_id=NEW.company_id AND q.booking_id=NEW.id AND q.work_order_id IS NOT NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- The lexically earlier existing sync trigger holds these rows until commit.
 SELECT * INTO v FROM public.visits WHERE company_id=NEW.company_id AND work_order_id=linked_job AND id=linked_visit;
 IF NOT FOUND OR v.status<>'scheduled' OR (v.scheduled_start,v.scheduled_end) IS DISTINCT FROM (NEW.starts_at,NEW.ends_at) THEN
  RAISE EXCEPTION 'Linked visit requires staff review' USING ERRCODE='PZ001';
 END IF;
 IF v.assigned_user_id IS NULL THEN RETURN NULL; END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Linked visit requires staff review' USING ERRCODE='PZ001';
 END IF;
 -- Match canonical assignJobVisit. Nonblocking because sync may hold credential shares already.
 IF NOT pg_try_advisory_xact_lock(hashtextextended(lower(NEW.company_id::text)||':visit-assignment:'||lower(v.assigned_user_id::text),0)) THEN
  RAISE EXCEPTION 'Linked visit is being updated' USING ERRCODE='PZ002';
 END IF;
 IF EXISTS (SELECT 1 FROM public.visits other WHERE other.company_id=NEW.company_id AND other.id<>v.id
  AND other.assigned_user_id=v.assigned_user_id AND other.status IN ('scheduled','arrived','in_progress')
  AND other.scheduled_start<NEW.ends_at AND other.scheduled_end>NEW.starts_at) THEN
  RAISE EXCEPTION 'Linked visit requires staff review' USING ERRCODE='PZ001';
 END IF;
 RETURN NULL;
END $fn$;
DROP TRIGGER IF EXISTS chatbot_booking_zz_linked_visit_overlap_guard ON public.chatbot_appointments;
CREATE TRIGGER chatbot_booking_zz_linked_visit_overlap_guard AFTER UPDATE OF starts_at,ends_at ON public.chatbot_appointments
 FOR EACH ROW WHEN (OLD.status='confirmed' AND NEW.status='confirmed' AND (OLD.starts_at,OLD.ends_at) IS DISTINCT FROM (NEW.starts_at,NEW.ends_at))
 EXECUTE FUNCTION public.guard_booking_linked_visit_overlap();
