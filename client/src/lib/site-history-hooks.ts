import {useState,useRef} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import type {z} from "zod";
import {assertSiteSession,readSitePage,writeSiteRow} from "./site-history-api";
import type {Scope} from "./site-history-contract";
export function useSitePage<T extends {companyId:string;propertyId:string}>(scope:Scope,part:string,schema:z.ZodType<T>,filter:Record<string,string>={}){
 const [offset,setOffset]=useState(0);const q=useQuery({queryKey:["site-history",scope.companyId,scope.actorId,scope.propertyId,part,filter,offset],queryFn:()=>readSitePage(scope,part,schema,offset,filter),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{assertSiteSession(scope);current=true;}catch{}
 return {offset,setOffset,q,data:current&&q.isSuccess&&q.isFetchedAfterMount&&!q.isFetching?q.data:undefined,current};
}
export function useSiteWrite(scope:Scope){
 const cache=useQueryClient(),lock=useRef(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState("");
 async function run<T extends {companyId:string;propertyId:string;id:string}>(method:"POST"|"PATCH",part:string,schema:z.ZodType<T>,id:string,body:unknown){
  if(lock.current||uncertain)return false;lock.current=true;setBusy(true);setError("");
  try{await writeSiteRow(scope,method,part,schema,body,id);await cache.invalidateQueries({queryKey:["site-history",scope.companyId,scope.actorId,scope.propertyId]});return true;}
  catch{setUncertain(true);setError("Save could not be verified. Review refreshed records before another change.");await cache.invalidateQueries({queryKey:["site-history",scope.companyId,scope.actorId,scope.propertyId]});return false;}
  finally{lock.current=false;setBusy(false);}
 }
 return {run,busy,uncertain,error,blocked:busy||uncertain};
}
