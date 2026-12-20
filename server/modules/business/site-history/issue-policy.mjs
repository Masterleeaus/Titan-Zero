import {statuses,severities,enumValue,text} from './validation.mjs';
// Explicit review transitions; no implied safety certification or automatic action.
const allowed={open:['open','monitoring','resolved','referred'],monitoring:['open','monitoring','resolved','referred'],resolved:['open'],referred:['open','monitoring','resolved','referred']};
export function planIssueReview(current,input){
 const prior=enumValue(current.status,statuses),status=enumValue(input.status,statuses),severity=enumValue(input.severity,severities),reason=text(input.reason,2000);
 if(!allowed[prior].includes(status))throw TypeError('Invalid issue transition');
 if(prior===status&&current.severity===severity)throw TypeError('No issue change');
 return {previousStatus:prior,status,severity,reason,resolved:status==='resolved',reopened:prior==='resolved'&&status==='open'};
}
export function issuePriority(row){return severities.indexOf(enumValue(row.severity,severities));}
