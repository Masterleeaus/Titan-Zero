import { AuthStorage } from "@/lib/auth-storage";
import { apiRequest } from "@/lib/queryClient";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { verifiedPage, verifiedReceipt, type Scope } from "./procurement-contract";
import type { z } from "zod";
const prefix="/api/desk/business/procurement";
export function assertScope(scope:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.companyId,scope.actorId);}
async function request(scope:Scope,method:string,path:string,body?:unknown){
 assertScope(scope);
 const response=await apiRequest(method,prefix+path,body,{expectedCompanyId:scope.companyId,expectedActorId:scope.actorId});
 const json:unknown=await response.json();
 assertScope(scope);
 if(!json||typeof json!=="object"||!("data" in json))throw Error("Invalid procurement response.");
 return json.data;
}
export function pagePath(path:string,search:string,offset:number,limit:number){return path+"?"+new URLSearchParams({search,offset:String(offset),limit:String(limit)});}
export async function loadPage<T extends {id:string;companyId:string}>(scope:Scope,path:string,schema:z.ZodType<T>,search:string,offset:number,limit=50){
 return verifiedPage(await request(scope,"GET",pagePath(path,search,offset,limit)),schema,scope.companyId,offset,limit);
}
export async function writeRecord(scope:Scope,method:"POST"|"PATCH",path:string,body:unknown,id:string){
 return verifiedReceipt(await request(scope,method,path,body),scope.companyId,id);
}
export function field(form:FormData,name:string){return String(form.get(name)??"").trim();}
export function optional(form:FormData,name:string){return field(form,name)||null;}
