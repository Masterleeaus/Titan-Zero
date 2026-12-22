import {dayWindow} from './day-window.mjs';
import {validateVisits} from './visit-evidence.mjs';
import {nextVisit} from './next-visit.mjs';
import {coverage} from './coverage.mjs';
import {visitConflicts} from './visit-conflicts.mjs';
import {groupJobs} from './job-groups.mjs';
import {dayTimeline} from './timeline.mjs';
import {reviewDay} from './day-review.mjs';
import {instant,iso,uuid,validActor} from './validation.mjs';
export function buildFieldDay(co,actor,date,timezone,row){
 if(!uuid(co)||!validActor(actor)||row.companyId!==co||row.actorId!==actor)throw Error('Day scope mismatch');
 const window=dayWindow(date,timezone,row.start,row.end),observedAt=iso(instant(row.observedAt)),visits=validateVisits(row.visits,co,actor,window);
 const schedule=coverage(visits.filter(v=>v.status!=='cancelled'&&v.scheduled).map(v=>v.scheduled));
 const recorded=coverage(visits.filter(v=>v.status==='completed'&&v.recordedInterval).map(v=>v.recordedInterval));
 const conflicts=visitConflicts(visits);
 return {companyId:co,actorId:actor,window,observedAt,visits,nextVisitId:nextVisit(visits,observedAt,window)?.id??null,groups:groupJobs(visits),timeline:dayTimeline(visits,window),schedule,recordedVisitMinutes:recorded.coveredMinutes,conflicts,review:reviewDay(visits,conflicts,observedAt,window),basis:{scheduledIsActual:false,recordedIsPayroll:false,locationTracked:false,completeDayLedger:false}};
}
