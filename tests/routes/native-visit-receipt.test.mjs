import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const source=readFileSync(new URL('../../server/modules/business/visit-creation-receipts.ts',import.meta.url),'utf8');
const body=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,'').replace('export async function','async function'))+'\ncreateJobVisitOnce';
const company='11111111-1111-1111-1111-111111111111',job='22222222-2222-2222-2222-222222222222',other='33333333-3333-3333-3333-333333333333',key='44444444-4444-4444-4444-444444444444',key2='55555555-5555-5555-5555-555555555555',actor='fixture-owner';
const start=new Date('2027-01-05T00:00:00Z'),end=new Date('2027-01-05T01:00:00Z');
function fixture(){
 const receipts=new Map(),calls=[],records=new Map();
 let writes=0,changed=false;
 class BusinessHttpError extends Error{constructor(status,message,code){super(message);this.status=status;this.code=code;}}
 const db={query:async(sql,args)=>{
   calls.push({sql,args});
   if(sql.includes('pg_advisory_xact_lock'))return{rows:[]};
   if(sql.includes('FROM public.work_orders'))return{rows:[{id:args[1]}]};
   if(sql.startsWith('SELECT visit_id,job_id,request_hash'))return{rows:receipts.has(args[1])?[receipts.get(args[1])]:[]};
   if(sql.includes('FROM public.visits v'))return{rows:changed?[]:[records.get(args[2])]};
   if(sql.startsWith('INSERT INTO public.api_v1_visit_creation_receipts')){receipts.set(args[1],{job_id:args[2],visit_id:args[3],request_hash:args[4]});return{rows:[{visit_id:args[3]}]};}
   throw Error('Unexpected synthetic SQL');
 }};
 const ctx={createHash,Date,BusinessHttpError,VISIT_COLUMNS:'id',unchangedBusinessRow:row=>({...row,unchanged:true}),createJobVisit:async(_db,co,j,a,b)=>{writes++;const row={id:'fixture-visit-'+writes,companyId:co,jobId:j,start:a.toISOString(),end:b.toISOString()};records.set(row.id,row);return row;}};
 return {db,calls,receipts,writes:()=>writes,setChanged:()=>{changed=true;},fn:runInNewContext(body,ctx)};
}
const hash=(domain,a=actor,j=job,s=start,e=end)=>createHash('sha256').update(JSON.stringify([domain,a,j,s.toISOString(),e.toISOString()])).digest('hex');
test('native exact replay uses same locked receipt, not a second visit or audit result',async()=>{
 const f=fixture();const row=await f.fn(f.db,company,actor,job,key,start,end,'native');
 assert.equal(f.receipts.get(key).request_hash,hash('visit.create.native'));
 assert.equal(f.calls[0].args[0],company+':api-v1-visit-create:'+key);
 const replay=await f.fn(f.db,company,actor,job,key,start,end,'native');
 assert.equal(replay.id,row.id);assert.equal(replay.unchanged,true);assert.equal(f.writes(),1);
 const second=await f.fn(f.db,company,actor,job,key2,start,end,'native');
 assert.notEqual(second.id,row.id);assert.equal(f.writes(),2);
});
test('domain, actor, job and interval mismatch refuse; original v1 domain stays unchanged',async()=>{
 const f=fixture();await f.fn(f.db,company,actor,job,key,start,end);
 assert.equal(f.receipts.get(key).request_hash,hash('visit.create.v1'));
 for(const args of [[actor,job,start,end,'native'],['other-actor',job,start,end,'v1'],[actor,other,start,end,'v1'],[actor,job,start,new Date(+end+1000),'v1']]){
   const [a,j,s,e,o]=args;await assert.rejects(()=>f.fn(f.db,company,a,j,key,s,e,o),err=>err.code==='IDEMPOTENCY_KEY_REUSED');
 }
 f.setChanged();await assert.rejects(()=>f.fn(f.db,company,actor,job,key,start,end),err=>err.code==='IDEMPOTENCY_KEY_REUSED');
 assert.equal(f.writes(),1);
});
