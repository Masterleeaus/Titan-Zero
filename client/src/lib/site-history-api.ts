import type {z} from "zod";
import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {pageSchema,verifyScope,type Scope} from "./site-history-contract";
export function assertSiteSession(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
function path(s:Scope,part:string){if(!/^[0-9a-f-]{36}$/i.test(s.propertyId)||!/^\/[a-z]+(?:\/[0-9a-f-]{36})?$/i.test(part))throw Error("Invalid site path");return "/api/desk/business/site-history/"+s.propertyId+part;}
export async function readSitePage<T extends {companyId:string;propertyId:string}>(s:Scope,part:string,schema:z.ZodType<T>,offset:number,filter:Record<string,string>={}){
 assertSiteSession(s);const params=new URLSearchParams({...filter,offset:String(offset),limit:"30"});
 const json=await(await apiRequest("GET",path(s,part)+"?"+params.toString(),undefined,{expectedCompanyId:s.companyId,expectedActorId:s.actorId})).json();assertSiteSession(s);
 const page=verifyScope(pageSchema(schema).parse(json.data),s);
 if(page.offset!==offset||page.limit!==30||page.rows.length>30)throw Error("Site page changed");for(const r of page.rows)verifyScope(r,s);return page;
}
export async function writeSiteRow<T extends {companyId:string;propertyId:string;id:string}>(s:Scope,method:"POST"|"PATCH",part:string,schema:z.ZodType<T>,body:unknown,id:string){
 assertSiteSession(s);const j=await(await apiRequest(method,path(s,part),body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId})).json();assertSiteSession(s);const row=verifyScope(schema.parse(j.data),s);if(row.id!==id)throw Error("Site record changed");return row;
}
