import type {FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {observation,conditions,type Scope} from "@/lib/site-history-contract";
import {useSiteWrite} from "@/lib/site-history-hooks";
import {Field,SelectField,value,SaveNotice} from "./SiteControls";
export function ObservationForm({scope,kind,disabled}:{scope:Scope;kind:"note"|"condition";disabled:boolean}){
 const w=useSiteWrite(scope);
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(disabled||w.blocked)return;const form=e.currentTarget,f=new FormData(form),id=crypto.randomUUID();const common={id,kind,body:value(f,"body"),visitId:value(f,"visit")||null};const body=kind==="note"?{...common,pinned:f.get("pinned")==="on"}:{...common,pinned:false,area:value(f,"area"),condition:value(f,"condition")};if(await w.run("POST","/observations",observation,id,body))form.reset();}
 return <Card className="p-3"><form onSubmit={submit} className="grid gap-2"><fieldset className="grid gap-2" disabled={disabled||w.blocked}><h4 className="font-semibold">{kind==="note"?"Add internal note":"Record observed condition"}</h4>{kind==="condition"&&<><Field name="area" label="Cleaning area"/><SelectField name="condition" label="Observed condition" values={conditions} defaultValue="not_assessed"/></>}<Field name="body" label="Observation (avoid access codes or sensitive personal details)" max={4000} multiline/><Field name="visit" label="Linked visit ID (optional)" max={36} required={false}/>{kind==="note"&&<label><input type="checkbox" name="pinned"/> Pin note</label>}<Button type="submit">Record observation</Button></fieldset><SaveNotice error={w.error}/></form></Card>;
}
