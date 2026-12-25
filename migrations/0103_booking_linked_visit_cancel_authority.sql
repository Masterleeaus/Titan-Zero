-- For an unstarted, synchronized linked visit, cancel the canonical booking first.
-- Do not silently cancel an appointment from the Jobs API or repair historical drift.
-- The safe migration runner owns the transaction.
CREATE OR REPLACE FUNCTION public.guard_linked_visit_cancel_authority() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $fn$
BEGIN
 IF EXISTS (SELECT 1 FROM public.estimates q
  JOIN public.chatbot_appointments b ON b.company_id=q.company_id AND b.id=q.booking_id
  JOIN public.work_orders j ON j.company_id=q.company_id AND j.id=q.work_order_id
  WHERE q.company_id=OLD.company_id AND q.work_order_id=OLD.work_order_id AND q.booking_visit_id=OLD.id
   AND b.status='confirmed' AND j.status='scheduled'
   AND (OLD.scheduled_start,OLD.scheduled_end)=(b.starts_at,b.ends_at)
   AND NOT EXISTS(SELECT 1 FROM public.visits v WHERE v.company_id=OLD.company_id AND v.work_order_id=OLD.work_order_id
    AND (v.status IN ('arrived','in_progress','completed') OR v.arrived_at IS NOT NULL OR v.completed_at IS NOT NULL))) THEN
  RAISE EXCEPTION 'Cancel the linked booking first' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS business_visit_zz_booking_cancel_guard ON public.visits;
CREATE TRIGGER business_visit_zz_booking_cancel_guard BEFORE UPDATE OF status ON public.visits FOR EACH ROW
 WHEN (OLD.status='scheduled' AND NEW.status='cancelled') EXECUTE FUNCTION public.guard_linked_visit_cancel_authority();
