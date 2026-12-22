import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {snapshot,assessment,template,templatePage,historyPage,checkTemplate,checkAssessment,type Scope,type Config,type Answers,type Decision} from "./job-intake-contract";
export function checkSession(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function request(s:Scope,method:"GET"|"POST",path:string,body?:unknown){checkSession(s);const j=await(await apiRequest(method,"/api/desk/business/job-intake"+path,body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId})).json();checkSession(s);return j.data;}
const jobPath=(s:Scope)=>"/jobs/"+encodeURIComponent(s.jobId);
export async function getIntake(s:Scope){const r=snapshot.parse(await request(s,"GET",jobPath(s)));if(r.companyId!==s.companyId||r.jobId!==s.jobId)throw Error("Job scope changed");if(r.assessment)checkAssessment(r.assessment,s);return r;}
export async function getTemplates(s:Scope,offset:number){const r=templatePage.parse(await request(s,"GET","/templates?offset="+offset));if(r.companyId!==s.companyId||r.offset!==offset)throw Error("Template page changed");for(const row of r.rows)checkTemplate(row,s);return r;}
export async function getHistory(s:Scope,offset:number){const r=historyPage.parse(await request(s,"GET",jobPath(s)+"/history?offset="+offset));if(r.companyId!==s.companyId||r.jobId!==s.jobId||r.offset!==offset)throw Error("History page changed");for(const row of r.rows)checkAssessment(row,s);return r;}
export async function saveTemplate(s:Scope,input:{id:string;templateId:string;expectedVersion:number;config:Config}){const r=checkTemplate(template.parse(await request(s,"POST","/templates",input)),s);if(r.id!==input.id||r.templateId!==input.templateId||r.version!==input.expectedVersion+1)throw Error("Template receipt changed");return r;}
export async function saveAssessment(s:Scope,input:{id:string;templateRevisionId:string;expectedVersion:number;answers:Answers;decision:Decision;reason:string}){const r=checkAssessment(assessment.parse(await request(s,"POST",jobPath(s),input)),s);if(r.id!==input.id||r.templateRevisionId!==input.templateRevisionId||r.version!==input.expectedVersion+1||r.decision!==input.decision)throw Error("Intake receipt changed");return r;}
