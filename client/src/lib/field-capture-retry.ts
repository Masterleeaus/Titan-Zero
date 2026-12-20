import {useRef,useState} from "react";
// Deliberately memory-only. No durable plaintext copy of customer notes on a shared device.
// Uncertain responses retain the exact immutable ID/payload for explicit retry.
export function useCaptureRetry<T>(send:(body:T)=>Promise<unknown>,onSaved:()=>void,isDefinitiveRejection?:(error:unknown)=>boolean){
 const pending=useRef<T|null>(null),lock=useRef(false),mayHaveCommitted=useRef(false),refreshRequired=useRef(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[rejected,setRejected]=useState(false),[refreshFailed,setRefreshFailed]=useState(false);
 async function submit(body?:T){
  if(lock.current||refreshRequired.current||(!pending.current&&!body))return;
  pending.current??=body!;lock.current=true;setBusy(true);setRejected(false);
  try{
   try{await send(pending.current);}
   catch(error){
    if(!mayHaveCommitted.current&&isDefinitiveRejection?.(error)){pending.current=null;setUncertain(false);setRejected(true);}
    else{mayHaveCommitted.current=true;setUncertain(true);}
    return;
   }
   // The receipt has been verified. A UI callback failure cannot undo that fact.
   pending.current=null;mayHaveCommitted.current=false;setUncertain(false);
   try{onSaved();}
   catch{refreshRequired.current=true;setRefreshFailed(true);}
  }finally{lock.current=false;setBusy(false);}
 }
 return {submit,busy,uncertain,rejected,refreshFailed};
}
