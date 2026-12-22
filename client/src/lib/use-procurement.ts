import { useRef,useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { assertScope,loadPage,writeRecord } from "./procurement-api";
import type { Scope } from "./procurement-contract";
export function useProcurementPage<T extends {id:string;companyId:string}>(scope:Scope,path:string,schema:z.ZodType<T>){
 const [search,setSearch]=useState(""),[offset,setOffset]=useState(0);
 const query=useQuery({queryKey:["procurement",scope.companyId,scope.actorId,path,search,offset],queryFn:()=>loadPage(scope,path,schema,search,offset),retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true});
 let current=false;try{assertScope(scope);current=true;}catch{/* hide previous scope */}
 const ready=current&&query.isSuccess&&query.isFetchedAfterMount&&!query.isFetching;
 return {search,setSearch:(v:string)=>{setSearch(v);setOffset(0);},offset,setOffset,query,ready,rows:ready?query.data.rows:[],hasMore:ready&&query.data.hasMore};
}
const unresolved=new Set<string>();
export function useProcurementWrite(scope:Scope){
 const key=JSON.stringify([scope.companyId,scope.actorId]);
 const cache=useQueryClient();
 const lock=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(()=>unresolved.has(key)),[error,setError]=useState("");
 async function run(method:"POST"|"PATCH",path:string,body:unknown,id:string){
  if(lock.current||uncertain||unresolved.has(key))return false;
  lock.current=true;unresolved.add(key);setBusy(true);setError("");
  try{
   assertScope(scope);await writeRecord(scope,method,path,body,id);assertScope(scope);
   await cache.invalidateQueries({queryKey:["procurement",scope.companyId,scope.actorId]});
   unresolved.delete(key);return true;
  }catch{
   // Any failed confirmation may be an unknown committed outcome. Do not blindly retry.
   setUncertain(true);setError("The save could not be confirmed. Review the latest records before making another change.");
   await cache.invalidateQueries({queryKey:["procurement",scope.companyId,scope.actorId]});
   return false;
  }finally{lock.current=false;setBusy(false);}
 }
 return {run,busy,uncertain,error,blocked:busy||uncertain||unresolved.has(key)};
}
export type ProcurementWrite=ReturnType<typeof useProcurementWrite>;
