import {getJobFinancialSummary} from '../job-financial-summary.mjs';
import {monthRange,reportPage} from './period.mjs';
import {requireId,scopedResult,isCurrency} from './integrity.mjs';
// Donor job profit report: retain canonical six-bucket assessment and evidence checks.
export async function readJobContributions(client,co,month,input={}){
 requireId(co);const period=monthRange(month),{offset,limit}=reportPage(input);
 const result=await client.query("SELECT id,company_id AS \"companyId\",title FROM public.work_orders WHERE company_id=$1 AND company_id=nullif(current_setting('app.company_id',true),'')::uuid AND status='completed' AND completed_at >= $2::timestamptz AND completed_at < $3::timestamptz ORDER BY completed_at,id LIMIT $4 OFFSET $5",[co,period.start,period.end,limit+1,offset]);
 scopedResult(result.rows,co,limit);const rows=[];
 for(const job of result.rows.slice(0,limit)){
  const s=await getJobFinancialSummary(client,co,job.id);if(!s||s.companyId!==co||s.jobId!==job.id)throw Error('Job changed during report');
  rows.push({id:job.id,companyId:co,title:job.title,currency:isCurrency(s.currency)?s.currency:null,soldExTax:s.soldExTax,estimatedTotal:s.estimatedTotal,actualTotal:s.actualTotal,variance:s.variance,grossContribution:s.grossContribution,billingReconciliationRequired:s.billingReconciliationRequired,costReconciliationRequired:s.costReconciliationRequired});
 }
 // Sequential current assessments, not a period-close snapshot or recognized net profit.
 return {companyId:co,period,offset,limit,hasMore:result.rows.length>limit,rows,basis:'current_cost_evidence_for_completed_jobs'};
}
