import {ApiError,apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {note,review,queue,detail,history,checkScope,checkItem,type Scope,type Mode,type CaptureInput,type ReviewInput} from "./field-capture-contract";
export function checkSession(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function request(s:Scope,method:"GET"|"POST",path:string,body?:unknown){checkSession(s);const j=await(await apiRequest(method,"/api/desk/business/field-capture/jobs/"+encodeURIComponent(s.jobId)+path,body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId})).json();checkSession(s);return j.data;}
export async function loadQueue(s:Scope,mode:Mode,offset:number){const p=checkScope(queue.parse(await request(s,"GET","?mode="+mode+"&offset="+offset)),s);if(p.mode!==mode||p.offset!==offset)throw Error("Queue changed");for(const row of p.rows)checkItem(row,s);return p;}
export async function loadDetail(s:Scope,id:string){const d=checkScope(detail.parse(await request(s,"GET","/"+encodeURIComponent(id))),s);if(d.item.id!==id)throw Error("Capture changed");checkItem(d.item,s);return d;}
export async function loadHistory(s:Scope,id:string,offset:number){const p=checkScope(history.parse(await request(s,"GET","/"+encodeURIComponent(id)+"/history?offset="+offset)),s);if(p.captureId!==id||p.offset!==offset)throw Error("History changed");for(const r of p.rows){checkScope(r,s);if(r.captureId!==id)throw Error("Review changed");}return p;}
// Exact parser rejection or exact pre-insert invalid visit; other errors remain uncertain.
export function isCaptureValidationRejection(error:unknown){return error instanceof ApiError&&((error.status===400&&error.message==="Invalid capture request")||(error.status===422&&error.message==="Invalid capture visit"));}
export async function saveNote(s:Scope,input:CaptureInput){const r=checkScope(note.parse(await request(s,"POST","",input)),s);if(r.id!==input.id||r.actorId!==s.actorId||r.originalText!==input.originalText||r.visitId!==input.visitId||r.source!==input.source)throw Error("Capture receipt changed");return r;}
export async function saveReview(s:Scope,id:string,input:ReviewInput){const r=checkScope(review.parse(await request(s,"POST","/"+encodeURIComponent(id)+"/review",input)),s);if(r.id!==input.id||r.captureId!==id||r.actorId!==s.actorId||r.version!==input.expectedVersion+1||r.action!==input.action)throw Error("Review receipt changed");return r;}
