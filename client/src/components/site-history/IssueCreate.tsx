import type {FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {issue,severities,type Scope} from "@/lib/site-history-contract";
import {useSiteWrite} from "@/lib/site-history-hooks";
import {Field,SelectField,value,SaveNotice} from "./SiteControls";
export function IssueCreate({scope,disabled}:{scope:Scope;disabled:boolean}){
 const w=useSiteWrite(scope);
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(disabled||w.blocked)return;const form=e.currentTarget,f=new FormData(form),id=crypto.randomUUID();if(await w.run("POST","/issues",issue,id,{id,eventId:crypto.randomUUID(),area:value(f,"area"),itemKey:value(f,"key"),title:value(f,"title"),description:value(f,"description"),severity:value(f,"severity")}))form.reset();}
 return <Card className="p-3"><form onSubmit={submit} className="grid gap-2"><fieldset disabled={disabled||w.blocked} className="grid gap-2"><h4 className="font-semibold">Record a site issue</h4><Field name="area" label="Area"/><Field name="key" label="Issue reference (stable item name)"/><Field name="title" label="Title" max={500}/><Field name="description" label="Observed evidence" max={4000} multiline/><SelectField name="severity" label="Reported severity" values={severities}/><Button type="submit">Record issue</Button></fieldset><SaveNotice error={w.error}/></form></Card>;
}
