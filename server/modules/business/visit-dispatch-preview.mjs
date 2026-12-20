/**
 * Native read-only dispatch preview. Behavioral source:
 * Titan-Zero-Field-Service-Workforce/packages/workforce/scheduling/
 * workforce-scheduling-conflict-evaluator.mjs, e74cfa4523de1fc33fa7c7b867cc90accecc2923.
 * Uses the canonical company staff directory and persisted visit windows.
 * Availability behavior: donor worker-availability-capacity-state.mjs (same revision).
 * Canonical booking hours/leave/confirmed appointments/live staffed holds;
 * Nearby field visit gaps (donor dispatch/routing.ts): property identity and measured
 * schedule slack only; missing route evidence requires review. No inferred capacity,
 * travel duration, competency or authority.
 */
import { workingWindows, coveredByWindows, MAX_RANGE_DAYS } from '../chatbot/bookings/availability.ts';
import { validateStaffHoursInput, BookingValidationError } from '../chatbot/bookings/validation.ts';

function hoursCoverage(hours, start, end) {
  // No nominal eight-hour fallback. Invalid/absent evidence and very long intervals
  // require review; the booking calendar is not automatically the worker's schedule.
  if (hours === null || end.getTime()-start.getTime()>MAX_RANGE_DAYS*86400000) return 'unknown';
  try {
    const settings=validateStaffHoursInput(hours);
    return coveredByWindows(workingWindows(settings,start,end),start,end)
      ? 'within_configured_hours' : 'outside_configured_hours';
  } catch (error) {
    if (error instanceof BookingValidationError) return 'unknown';
    throw error;
  }
}

const travelHorizonMinutes=24*60;
function travelLeg(direction,value) {
  if(value===null)return null;
  if(!value || typeof value!=='object' || Array.isArray(value) ||
     typeof value.gapMinutes!=='number' || !Number.isFinite(value.gapMinutes) ||
     value.gapMinutes<0 || value.gapMinutes>travelHorizonMinutes ||
     !['same_recorded_property','different_recorded_property','property_unknown'].includes(value.siteRelation))
    throw Error('Invalid travel gap evidence');
  return {direction,gapMinutes:value.gapMinutes,siteRelation:value.siteRelation,
    readiness:value.siteRelation==='same_recorded_property'?'same_property_recorded':'travel_evidence_missing'};
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readVisitDispatchPreview(client, companyId, actor, input) {
  const { jobId, visitId, search = '', limit = 100, offset = 0 } = input;
  if (![companyId, jobId, visitId].every(id => typeof id === 'string' && uuid.test(id)) ||
      typeof actor !== 'string' || !actor || actor.length > 255 ||
      typeof search !== 'string' || search.length > 100 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    throw new TypeError('Invalid dispatch preview request');
  }
  // One statement/snapshot. Exclude the target visit itself; adjacent half-open
  // intervals are valid. Same active statuses and interval predicate as assignment.
  const result = await client.query(`
    SELECT v.company_id AS "companyId", v.work_order_id AS "jobId",
           v.id AS "visitId", v.scheduled_start AS "scheduledStart",
           v.scheduled_end AS "scheduledEnd", candidates.rows
    FROM visits v
    JOIN work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',s.id,'name',s.name,'companyId',s."companyId",'role',s.role,
        'overlap',EXISTS(
          SELECT 1 FROM visits other
          WHERE other.company_id=v.company_id AND other.assigned_user_id=s.id::uuid
            AND other.id<>v.id AND other.status IN ('scheduled','arrived','in_progress')
            AND other.scheduled_start<v.scheduled_end AND other.scheduled_end>v.scheduled_start
        ),
        'bookingConflict',EXISTS(
          SELECT 1 FROM chatbot_appointments b
          WHERE b.company_id=v.company_id AND b.staff_user_id=s.id
            AND b.status='confirmed'
            AND COALESCE(b.blocked_range,tstzrange(b.starts_at,b.ends_at,'[)'))
                && tstzrange(v.scheduled_start,v.scheduled_end,'[)')
            AND NOT EXISTS (
              SELECT 1 FROM estimates q
              JOIN visits linked ON linked.company_id=q.company_id
                AND linked.id=q.booking_visit_id AND linked.work_order_id=q.work_order_id
              WHERE q.company_id=b.company_id AND q.booking_id=b.id AND q.status='approved'
                AND linked.assigned_user_id=s.id::uuid
                AND linked.scheduled_start=b.starts_at AND linked.scheduled_end=b.ends_at
                AND linked.status IN ('scheduled','arrived','in_progress')
                AND (linked.id=v.id OR
                     (linked.scheduled_start<v.scheduled_end AND linked.scheduled_end>v.scheduled_start))
            )
        ),
        'holdConflict',EXISTS(
          SELECT 1 FROM chatbot_booking_holds hold
          JOIN chatbot_booking_calendars cal ON cal.company_id=hold.company_id AND cal.id=hold.calendar_id
          WHERE hold.company_id=v.company_id AND hold.staff_user_id=s.id
            AND hold.released_at IS NULL AND hold.expires_at>statement_timestamp()
            AND hold.starts_at<v.scheduled_end+make_interval(mins=>cal.buffer_minutes)
            AND hold.ends_at>v.scheduled_start-make_interval(mins=>cal.buffer_minutes)
        ),
        'previousVisit',(
          SELECT jsonb_build_object(
            'gapMinutes',extract(epoch FROM (v.scheduled_start-neighbour.scheduled_end))/60,
            'siteRelation',CASE WHEN j.property_id IS NULL OR neighbour_job.property_id IS NULL THEN 'property_unknown'
              WHEN j.property_id=neighbour_job.property_id THEN 'same_recorded_property' ELSE 'different_recorded_property' END)
          FROM visits neighbour JOIN work_orders neighbour_job
            ON neighbour_job.company_id=neighbour.company_id AND neighbour_job.id=neighbour.work_order_id
          WHERE neighbour.company_id=v.company_id AND neighbour.assigned_user_id=s.id::uuid
            AND neighbour.id<>v.id AND neighbour.status IN ('scheduled','arrived','in_progress')
            AND neighbour.scheduled_end<=v.scheduled_start
            AND neighbour.scheduled_end>=v.scheduled_start-interval '24 hours'
          ORDER BY neighbour.scheduled_end DESC,
            CASE WHEN j.property_id IS NOT NULL AND neighbour_job.property_id=j.property_id THEN 1 ELSE 0 END,
            neighbour.id LIMIT 1
        ),
        'nextVisit',(
          SELECT jsonb_build_object(
            'gapMinutes',extract(epoch FROM (neighbour.scheduled_start-v.scheduled_end))/60,
            'siteRelation',CASE WHEN j.property_id IS NULL OR neighbour_job.property_id IS NULL THEN 'property_unknown'
              WHEN j.property_id=neighbour_job.property_id THEN 'same_recorded_property' ELSE 'different_recorded_property' END)
          FROM visits neighbour JOIN work_orders neighbour_job
            ON neighbour_job.company_id=neighbour.company_id AND neighbour_job.id=neighbour.work_order_id
          WHERE neighbour.company_id=v.company_id AND neighbour.assigned_user_id=s.id::uuid
            AND neighbour.id<>v.id AND neighbour.status IN ('scheduled','arrived','in_progress')
            AND neighbour.scheduled_start>=v.scheduled_end
            AND neighbour.scheduled_start<=v.scheduled_end+interval '24 hours'
          ORDER BY neighbour.scheduled_start ASC,
            CASE WHEN j.property_id IS NOT NULL AND neighbour_job.property_id=j.property_id THEN 1 ELSE 0 END,
            neighbour.id LIMIT 1
        ),
        'hours',CASE WHEN h.staff_user_id IS NULL THEN NULL
          ELSE jsonb_build_object('timezone',h.timezone,'availability',h.availability) END,
        'onLeave',EXISTS(
          SELECT 1 FROM chatbot_booking_staff_time_off absence
          WHERE absence.company_id=v.company_id AND absence.staff_user_id=s.id
            AND absence.starts_at<v.scheduled_end AND absence.ends_at>v.scheduled_start
        )
      ) ORDER BY lower(s.name),s.id),'[]'::jsonb) AS rows
      FROM public.business_list_staff($1,$2,$5,$6,$7) s
      LEFT JOIN chatbot_booking_staff_hours h
        ON h.company_id=v.company_id AND h.staff_user_id=s.id
    ) candidates
    WHERE v.company_id=$1 AND v.work_order_id=$3 AND v.id=$4
      AND v.status='scheduled' AND j.status NOT IN ('completed','cancelled')
  `, [companyId,actor,jobId,visitId,search.trim(),limit,offset]);
  if (!result.rows.length) return null;
  if (result.rows.length !== 1) throw Error('Invalid dispatch snapshot');
  const row = result.rows[0];
  if (row.companyId !== companyId.toLowerCase() ||
      row.jobId !== jobId.toLowerCase() || row.visitId !== visitId.toLowerCase() ||
      !(row.scheduledStart instanceof Date) || !(row.scheduledEnd instanceof Date) ||
      !Number.isFinite(row.scheduledStart.getTime()) ||
      !Number.isFinite(row.scheduledEnd.getTime()) ||
      row.scheduledEnd <= row.scheduledStart ||
      !Array.isArray(row.rows) || row.rows.length > limit) {
    throw Error('Invalid dispatch snapshot');
  }
  const seen = new Set();
  const candidates = row.rows.map(staff => {
    if (!staff || staff.companyId !== row.companyId ||
        typeof staff.id !== 'string' || !uuid.test(staff.id) ||
        staff.id !== staff.id.toLowerCase() || seen.has(staff.id) ||
        typeof staff.name !== 'string' ||
        !['owner','admin','member'].includes(staff.role) ||
        typeof staff.overlap !== 'boolean' || typeof staff.onLeave !== 'boolean' ||
        typeof staff.bookingConflict !== 'boolean' || typeof staff.holdConflict !== 'boolean' ||
        !Object.hasOwn(staff,'hours')) throw Error('Invalid dispatch candidate');
    seen.add(staff.id);
    const coverage=hoursCoverage(staff.hours,row.scheduledStart,row.scheduledEnd);
    const travelGaps=[travelLeg('previous',staff.previousVisit),travelLeg('next',staff.nextVisit)].filter(Boolean);
    const travelReview=travelGaps.some(leg=>leg.readiness==='travel_evidence_missing');
    const reasons=[];
    if(staff.overlap)reasons.push('overlapping_active_visit');
    if(staff.bookingConflict)reasons.push('confirmed_booking_conflict');
    if(staff.holdConflict)reasons.push('active_booking_hold_conflict');
    if(staff.onLeave)reasons.push('recorded_time_off');
    if(coverage==='outside_configured_hours')reasons.push('outside_configured_hours');
    const blocked=reasons.length>0;
    if(coverage==='unknown')reasons.push('working_hours_unknown');
    if(travelReview)reasons.push('travel_evidence_missing');
    return {id:staff.id,name:staff.name,companyId:staff.companyId,role:staff.role,
      conflict:staff.overlap ? 'overlapping_active_visit' : 'no_visit_overlap_observed',
      hoursCoverage:coverage,timeOffConflict:staff.onLeave,
      bookingConflict:staff.bookingConflict,holdConflict:staff.holdConflict,
      availability:blocked?'blocked':coverage==='unknown'||travelReview?'review_required':'within_recorded_hours_no_observed_conflict',
      travelGaps,reasons};
  });
  return {companyId:row.companyId,jobId:row.jobId,visitId:row.visitId,
    scheduledStart:row.scheduledStart.toISOString(),scheduledEnd:row.scheduledEnd.toISOString(),
    offset,limit,rows:candidates,checkedScope:'active_visits_staff_hours_time_off_confirmed_bookings_and_live_staffed_holds',
    requestedMinutes:(row.scheduledEnd.getTime()-row.scheduledStart.getTime())/60000,
    travelHorizonMinutes,travelDurationsVerified:false,
    proposalOnly:true,grantsAuthority:false};
}
