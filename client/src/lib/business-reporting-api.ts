import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {monthly,contribution,receipt,pageSchema,verifiedScope,type Scope} from "./business-reporting-contract";
export function reportSession(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function raw(s:Scope,path:string,month:string,offset?:number){
 reportSession(s);
 const params=new URLSearchParams({month});if(offset!==undefined){params.set("offset",String(offset));params.set("limit","50");}
 const res=await apiRequest("GET","/api/desk/business/reports/"+path+"?"+params.toString(),undefined,{expectedCompanyId:s.companyId,expectedActorId:s.actorId});
 const json=await res.json();reportSession(s);return json.data;
}
export async function loadMonthly(s:Scope,m:string){return verifiedScope(monthly.parse(await raw(s,"monthly",m)),s,m);}
export async function loadContributions(s:Scope,m:string,offset:number){const x=verifiedScope(pageSchema(contribution).parse(await raw(s,"contributions",m,offset)),s,m);if(x.offset!==offset||x.limit!==50||x.rows.length>50)throw Error("Report page changed");return x;}
export async function loadReceipts(s:Scope,m:string,offset:number){const x=verifiedScope(pageSchema(receipt).parse(await raw(s,"receipts",m,offset)),s,m);if(x.offset!==offset||x.limit!==50||x.rows.length>50)throw Error("Report page changed");return x;}
