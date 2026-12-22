import {instant} from './validation.mjs';
// Review blockers are observations only; unavailable sibling ledgers stay
// unknown. This cannot certify payroll, close a day or approve an expense.
export function reviewDay(visits,conflicts,observedAt,window){
 const now=instant(observedAt),start=instant(window.start),end=instant(window.end);
 const active=visits.filter(v=>['arrived','in_progress'].includes(v.status));
 const outstanding=visits.filter(v=>v.scheduled&&v.status==='scheduled'&&instant(v.scheduledEnd)<=now);
 const invalid=visits.filter(v=>v.evidenceIssue);
 const checks=[
  {key:'active_visits',state:active.length?'review':'clear',count:active.length},
  {key:'past_scheduled',state:outstanding.length?'review':'clear',count:outstanding.length},
  {key:'visit_evidence',state:invalid.length?'review':'clear',count:invalid.length},
  {key:'schedule_overlap',state:conflicts.count?'review':'clear',count:conflicts.count},
  ...['attendance','activity','mileage','expense_receipts','offline_queue'].map(key=>({key,state:'unknown',count:null}))
 ];
 return {checks,dayState:now<start?'future':now>=end?'past':'current',visitReviewClear:checks.slice(0,4).every(x=>x.state==='clear'),closureAuthorized:false,dayClosed:false,payrollVerified:false};
}
