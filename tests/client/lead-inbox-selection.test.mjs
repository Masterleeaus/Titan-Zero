import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { leadInboxHref, leadInboxSelection } from "../../client/src/lib/contact-categories.ts";
const read=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const id="33333333-3333-4333-8333-333333333333";
const route=read("server/connectors/bridge/routes.ts");
const source=route.match(/router\.get\('\/api\/connectors\/lead-inbox', \.\.\.leadReadGuards, (async \(req: Request, res: Response\) => \{[^]*?\n {2}\})\);/)?.[1];
assert.ok(source);
class LeadProgressionError extends Error {constructor(code){super(code);this.code=code;}}
test("exact older enquiry lookup uses the existing scoped manager adapter and never falls back",async()=>{
 const oldest={companyId:A,id};
 const rows=[oldest,...Array.from({length:100},(_,i)=>({companyId:A,id:"new-"+i}))];
 let reads=0,lists=0;
 const leads={listForActor:async()=>{lists++;return rows.slice(1);},findForActor:async(co,actor,key)=>{reads++;if(actor!=="owner")throw new LeadProgressionError("forbidden");return rows.find(row=>row.companyId===co&&row.id===key)??null;}};
 async function invoke(query,company=A,actor="owner",adapter=leads){
  const run=runInNewContext("("+stripTypeScriptTypes(source)+")",{scope:(_req,res)=>company||(res.status(403),null),actorOf:()=>actor,deps:{leads:adapter},LeadProgressionError});
  const output={status:200};
  const res={status(n){output.status=n;return this;},setHeader(){},json(body){output.body=body;return this;}};
  await run({query},res);return JSON.parse(JSON.stringify(output));
 }
 const exact=await invoke({lead_id:id});assert.deepEqual(exact,{status:200,body:{leads:[oldest]}});
 assert.deepEqual(await invoke({lead_id:id},B),{status:200,body:{leads:[]}});
 assert.equal((await invoke({lead_id:id},A,"member")).status,403);
 assert.equal((await invoke({lead_id:id},A,null)).status,401);
 for(const value of ["",{},[id,id],"bad"])assert.equal((await invoke({lead_id:value})).status,400);
 assert.equal((await invoke({lead_id:id},A,"owner",{listForActor:leads.listForActor})).status,503);
 assert.equal(reads,3);assert.equal(lists,0);
 const latest=await invoke({limit:"100"});assert.equal(latest.body.leads.length,100);assert.ok(!latest.body.leads.some(row=>row.id===id));assert.equal(lists,1);
});
test("exact PG lookup remains inside current tenant and manager check, no write",()=>{
 const pg=read("server/connectors/leads/intake-lead-pg.ts").split("async findForActor")[1].split("async listForActor")[0];
 assert.match(pg,/withTenant\(pool, companyId/);
 assert.ok(pg.indexOf("await requireLeadManager")<pg.indexOf("SELECT id"));
 assert.match(pg,/WHERE company_id = \$1 AND id = \$2 LIMIT 1/);
 assert.match(pg,/\[companyId, leadId\]/);
 assert.doesNotMatch(pg,/\b(?:INSERT|UPDATE|DELETE)\b/);
});
test("lead links carry exact company and lead; malformed and foreign links are not latest fallback",()=>{
 const href=leadInboxHref(id,A);assert.ok(href);
 assert.deepEqual(leadInboxSelection(href.split("?")[1],A),{kind:"selected",leadId:id});
 assert.deepEqual(leadInboxSelection(href.split("?")[1],B),{kind:"invalid"});
 assert.deepEqual(leadInboxSelection("category=leads&mode=manage",A),{kind:"latest"});
 for(const search of ["record="+id,"workspace="+A,"record="+id+"&record="+id+"&workspace="+A,"record=bad&workspace="+A])assert.deepEqual(leadInboxSelection(search,A),{kind:"invalid"});
 assert.equal(leadInboxHref("bad",A),null);
});
test("selected reply rejects foreign, wrong ID, malformed and multiple rows; selection never silently loads latest",()=>{
 const api=read("client/src/lib/lead-inbox-api.ts");
 const fn=api.match(/export function checkedLeadInboxRows\([^]*?\n\}/)?.[0];assert.ok(fn);
 const checked=runInNewContext(stripTypeScriptTypes(fn.replace("export ",""))+"\ncheckedLeadInboxRows");
 assert.equal(checked([{companyId:A,id}],A,id).length,1);
 assert.equal(checked([],A,id).length,0);
 for(const rows of [null,[null],[{companyId:B,id}],[{companyId:A,id:"other"}],[{companyId:A,id},{companyId:A,id}]])assert.throws(()=>checked(rows,A,id),/changed/);
 const contacts=read("client/src/pages/ContactsPage.tsx"), page=read("client/src/pages/LeadInboxPage.tsx");
 assert.match(contacts,/category==="leads"\?leadInboxHref\(row.id,companyId\)/);
 assert.match(contacts,/leadSelection.kind==="invalid"\?<p role="alert">/);
 assert.match(page,/selection.companyId!==membership.companyId\|\|selection.actorId!==membership.actorId/);
 assert.match(page,/leadId\?\?"latest"\], queryFn: \(\) => getLeadInbox\(companyId, actorId,leadId\)/);
});
