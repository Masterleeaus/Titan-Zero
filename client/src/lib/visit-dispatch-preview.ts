/** Scoped, read-only projection for the selected native visit/staff candidate. */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DispatchScope={companyId:string;jobId:string;visitId:string;scheduledStart:string;scheduledEnd:string;staffId:string;offset:number};
export const dispatchReasons={
  overlapping_active_visit:"Overlapping field visit",
  confirmed_booking_conflict:"Confirmed booking or calendar buffer overlaps",
  active_booking_hold_conflict:"Active booking reservation overlaps",
  recorded_time_off:"Recorded time off",
  outside_configured_hours:"Outside configured staff hours",
  working_hours_unknown:"Working hours need verification",
  travel_evidence_missing:"Travel time between sites needs verification",
} as const;
type Reason=keyof typeof dispatchReasons;
type TravelGap={direction:"previous"|"next";gapMinutes:number;siteRelation:"same_recorded_property"|"different_recorded_property"|"property_unknown";readiness:"same_property_recorded"|"travel_evidence_missing"};
type Availability="blocked"|"review_required"|"within_recorded_hours_no_observed_conflict";
export type DispatchCandidate={id:string;availability:Availability;reasons:Reason[];travelGaps:TravelGap[]};
export function dispatchPreviewPath(scope:DispatchScope,search:string):string{
  if(![scope.companyId,scope.jobId,scope.visitId,scope.staffId].every(v=>uuid.test(v)) ||
    typeof search!=="string" || search.trim().length>100 || !Number.isInteger(scope.offset)||scope.offset<0||scope.offset>100000)throw Error("Invalid dispatch preview scope.");
  return "/api/desk/business/jobs/"+scope.jobId+"/visits/"+scope.visitId+"/dispatch-preview?search="+encodeURIComponent(search.trim())+"&limit=100&offset="+scope.offset;
}
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Dispatch preview could not be verified.");
 return value as Record<string,unknown>;
}
function instant(value:unknown){return typeof value==="string"?Date.parse(value):NaN;}
export function validatedDispatchCandidate(value:unknown,scope:DispatchScope):DispatchCandidate{
 const data=record(value);
 const start=instant(data.scheduledStart),end=instant(data.scheduledEnd);
 if(data.companyId!==scope.companyId||data.jobId!==scope.jobId||data.visitId!==scope.visitId||
    !Number.isFinite(start)||!Number.isFinite(end)||end<=start||
    start!==instant(scope.scheduledStart)||end!==instant(scope.scheduledEnd)||
    data.offset!==scope.offset||data.limit!==100||data.proposalOnly!==true||data.grantsAuthority!==false||
    data.travelHorizonMinutes!==1440||data.travelDurationsVerified!==false||
    data.checkedScope!=="active_visits_staff_hours_time_off_confirmed_bookings_and_live_staffed_holds"||
    !Array.isArray(data.rows)||data.rows.length>100)throw Error("Dispatch preview changed. Refresh this visit.");
 const seen=new Set<string>();
 let selected:DispatchCandidate|undefined;
 for(const value of data.rows){
   const row=record(value);
   if(row.companyId!==scope.companyId||typeof row.id!=="string"||!uuid.test(row.id)||seen.has(row.id)||
      typeof row.availability!=="string"||!["blocked","review_required","within_recorded_hours_no_observed_conflict"].includes(row.availability)||
      !Array.isArray(row.reasons)||row.reasons.some(r=>typeof r!=="string"||!Object.hasOwn(dispatchReasons,r))||
      new Set(row.reasons).size!==row.reasons.length||!Array.isArray(row.travelGaps)||row.travelGaps.length>2)throw Error("Invalid dispatch candidate.");
   seen.add(row.id);
   const directions=new Set<string>();
   const gaps=row.travelGaps.map(value=>{
     const leg=record(value);
     if((leg.direction!=="previous"&&leg.direction!=="next")||directions.has(leg.direction)||
        typeof leg.gapMinutes!=="number"||!Number.isFinite(leg.gapMinutes)||leg.gapMinutes<0||leg.gapMinutes>1440||
        !["same_recorded_property","different_recorded_property","property_unknown"].includes(String(leg.siteRelation))||
        leg.readiness!==(leg.siteRelation==="same_recorded_property"?"same_property_recorded":"travel_evidence_missing"))throw Error("Invalid travel evidence.");
     directions.add(leg.direction);
     return {direction:leg.direction,gapMinutes:leg.gapMinutes,siteRelation:leg.siteRelation,readiness:leg.readiness} as TravelGap;
   });
   const reasons=row.reasons as Reason[];
   const blocked=reasons.some(r=>r!=="working_hours_unknown"&&r!=="travel_evidence_missing");
   const expected=blocked?"blocked":reasons.length?"review_required":"within_recorded_hours_no_observed_conflict";
   if(row.availability!==expected||reasons.includes("travel_evidence_missing")!==gaps.some(g=>g.readiness==="travel_evidence_missing"))throw Error("Inconsistent dispatch evidence.");
   if(row.id===scope.staffId)selected={id:row.id,availability:expected,reasons,travelGaps:gaps};
 }
 if(!selected)throw Error("Selected staff no longer appears in current results. Refresh staff.");
 return selected;
}
