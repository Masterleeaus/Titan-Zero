import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {fieldDay,verifyDay,type Scope} from "./field-day-contract";
export function checkFieldSession(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
export async function loadFieldDay(s:Scope,date:string,timezone:string){checkFieldSession(s);const p=new URLSearchParams({date,timezone});const res=await apiRequest("GET","/api/desk/business/my-day?"+p.toString(),undefined,{expectedCompanyId:s.companyId,expectedActorId:s.actorId});const j=await res.json();checkFieldSession(s);return verifyDay(fieldDay.parse(j.data),s,date,timezone);}
