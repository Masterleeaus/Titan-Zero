// Mounted internal jobs/visits against real tenant PG. Jobs are synthetic
// canonical records; no dependency on the held quote API or paid activation.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';
import { readMigration } from './tenancy-migration-chain.mjs';

const STAFF = '55555555-5555-4555-8555-555555555555', OTHER_STAFF = '66666666-6666-4666-8666-666666666666', BETA_STAFF = '77777777-7777-4777-8777-777777777777';
const { db, call, token, owner, admin, member, other, key, close } = await startApiV1({visitReceipts:true});
const hdr = k => ({'Idempotency-Key':k});
const assertStatus=(response,status)=>{assert.equal(response.status,status,JSON.stringify(response.body));return response.body.data;};
const now=Date.now(), start=new Date(now+86400000).toISOString(), end=new Date(now+86400000+7200000).toISOString();
const interval={start,end};
async function queryAsCompany(company,work){
  await db.query('BEGIN');
  try{await db.query("SELECT set_config('app.company_id',$1,true)",[company]);const value=await work();await db.query('COMMIT');return value;}
  catch(error){await db.query('ROLLBACK');throw error;}
}
try {
  await db.query('INSERT INTO users(id,name) VALUES($1,$2),($3,$4),($5,$6)', [STAFF,'Sam Cleaner',OTHER_STAFF,'Alex Cleaner',BETA_STAFF,'Beta Cleaner']);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$4,'member'),($2,$4,'member'),($3,$5,'member')", [STAFF,OTHER_STAFF,BETA_STAFF,A,B]);
  const staff=token(STAFF,A), otherStaff=token(OTHER_STAFF,A), betaStaff=token(BETA_STAFF,B);
  async function makeJob(company,title){
    const client=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,$2) RETURNING id",[company,title+' customer'])).rows[0].id;
    return (await db.query("INSERT INTO work_orders(company_id,client_id,title,currency,total_cents) VALUES($1,$2,$3,'AUD',15000) RETURNING id",[company,client,title])).rows[0].id;
  }
  const job=await makeJob(A,'Regular clean'), second=await makeJob(A,'Second clean'), beta=await makeJob(B,'Beta clean');
  const path='/jobs/'+job, upper='/jobs/'+job.toUpperCase(), visits=path+'/visits';
  assert.notEqual(upper,path);
  assert.equal((await call('GET','/jobs',member)).status,403);
  assert.equal((await call('GET','/jobs',owner)).body.data.length,2);
  assert.equal((await call('GET',upper,owner)).body.data.title,'Regular clean');
  assert.equal((await call('GET','/jobs/'+beta,owner)).status,404);
  assert.equal((await call('POST','/jobs/'+beta+'/visits',owner,interval,hdr(key()))).status,404);
  assert.equal((await call('POST',visits,member,interval,hdr(key()))).status,403);
  assert.equal((await call('POST',visits,owner,interval)).body.code,'IDEMPOTENCY_KEY_REQUIRED');
  const invalidKey=key();
  assert.equal((await call('POST',visits,owner,{start:end,end:start},hdr(invalidKey))).status,400);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_v1_visit_creation_receipts WHERE idempotency_key=$1',[invalidKey])).rows[0].n,0);
  // Durable tenant-scoped creation: same key, same actor, same canonical UTC interval.
  const k=key();
  const created=await Promise.all([call('POST',visits,owner,interval,hdr(k)),call('POST',upper+'/visits',owner,interval,hdr(k.toUpperCase()))]);
  const visit=assertStatus(created[0],200);assert.deepEqual(assertStatus(created[1],200),visit);
  assert.equal(visit.workOrderId,job);
  const offsetStart=new Date(start).toISOString().replace('Z','+00:00');
  assert.deepEqual(assertStatus(await call('POST',visits,owner,{start:offsetStart,end},hdr(k)),200),visit);
  const conflict=async(p,auth,body)=>{const r=await call('POST',p,auth,body,hdr(k));assert.deepEqual([r.status,r.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);};
  await conflict(visits,admin,interval);
  await conflict(visits,owner,{start,end:new Date(Date.parse(end)+60000).toISOString()});
  await conflict('/jobs/'+second+'/visits',owner,interval);
  const independent=assertStatus(await call('POST','/jobs/'+beta+'/visits',other,interval,hdr(k)),200);
  assert.notEqual(independent.id,visit.id);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_v1_visit_creation_receipts WHERE idempotency_key=$1',[k])).rows[0].n,2);
  const auditCount=async(id,action)=> (await db.query('SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1 AND action=$2',[id,action])).rows[0].n;
  assert.equal(await auditCount(visit.id,'business.visit.create'),1);
  assert.equal(await auditCount(independent.id,'business.visit.create'),1);
  // Retired and rescheduled records never recreate or mutate from retry.
  const goneKey=key(), changedKey=key(), secondVisits='/jobs/'+second+'/visits';
  const gone=assertStatus(await call('POST',secondVisits,owner,interval,hdr(goneKey)),200);
  await db.query('DELETE FROM visits WHERE company_id=$1 AND id=$2',[A,gone.id]); // synthetic administrative deletion
  const goneReplay=await call('POST',secondVisits,owner,interval,hdr(goneKey));
  assert.deepEqual([goneReplay.status,goneReplay.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM visits WHERE id=$1',[gone.id])).rows[0].n,0);
  const changed=assertStatus(await call('POST',secondVisits,owner,interval,hdr(changedKey)),200);
  const shifted={start:new Date(Date.parse(start)+3600000).toISOString(),end:new Date(Date.parse(end)+3600000).toISOString()};
  await db.query('UPDATE visits SET scheduled_start=$3,scheduled_end=$4,updated_at=clock_timestamp() WHERE company_id=$1 AND id=$2',[A,changed.id,shifted.start,shifted.end]);
  for(const body of [interval,shifted]){const r=await call('POST',secondVisits,owner,body,hdr(changedKey));assert.deepEqual([r.status,r.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);}
  assert.equal(await auditCount(gone.id,'business.visit.create'),1);assert.equal(await auditCount(changed.id,'business.visit.create'),1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_v1_visit_creation_receipts WHERE company_id=$1 AND idempotency_key IN($2,$3)',[A,goneKey,changedKey])).rows[0].n,2);
  // Parent cascade leaves a tombstone: old parent is hidden, while replay
  // against another current job cannot resurrect the original visit.
  const retiredParent=await makeJob(A,'Retired parent'), parentKey=key();
  const parentVisit=assertStatus(await call('POST','/jobs/'+retiredParent+'/visits',owner,interval,hdr(parentKey)),200);
  await db.query('DELETE FROM work_orders WHERE company_id=$1 AND id=$2',[A,retiredParent]);
  assert.equal((await call('POST','/jobs/'+retiredParent+'/visits',owner,interval,hdr(parentKey))).status,404);
  const replacement=await call('POST',secondVisits,owner,interval,hdr(parentKey));
  assert.deepEqual([replacement.status,replacement.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM visits WHERE id=$1',[parentVisit.id])).rows[0].n,0);
  assert.equal(await auditCount(parentVisit.id,'business.visit.create'),1);
  // Actual registered 0068 credential trigger: absent/expiry-at-end/foreign
  // all deny assignment without state or audit; current evidence allows.
  await db.query("INSERT INTO workforce_job_requirements(company_id,work_order_id,skill_code) VALUES($1,$2,'specialist')",[A,job]);
  const assignment=visits+'/'+visit.id+'/assignment';
  const refused=await call('PATCH',assignment,owner,{userId:STAFF});
  assert.deepEqual([refused.status,refused.body.code],[409,'STAFF_COMPETENCY_REQUIRED']);
  assert.equal(await auditCount(visit.id,'business.visit.assign'),0);
  await queryAsCompany(A,()=>db.query("INSERT INTO workforce_staff_credentials(company_id,staff_user_id,skill_code,evidence_ref,verified_by,expires_at) VALUES($1,$2,'specialist','fixture-end','a-owner',$3)",[A,STAFF,end]));
  const boundary=await call('PATCH',assignment,owner,{userId:STAFF});assert.deepEqual([boundary.status,boundary.body.code],[409,'STAFF_COMPETENCY_REQUIRED']);
  assert.equal((await call('PATCH',assignment,owner,{userId:BETA_STAFF})).status,409);
  assert.equal((await db.query('SELECT assigned_user_id FROM visits WHERE id=$1',[visit.id])).rows[0].assigned_user_id,null);
  const credential=await queryAsCompany(A,()=>db.query("INSERT INTO workforce_staff_credentials(company_id,staff_user_id,skill_code,evidence_ref,verified_by,expires_at) VALUES($1,$2,'specialist','fixture-valid','a-owner',$3) RETURNING id",[A,STAFF,new Date(Date.parse(end)+86400000).toISOString()]));
  assert.equal(assertStatus(await call('PATCH',assignment,owner,{userId:STAFF}),200).assignedUserId,STAFF);
  assert.equal(await auditCount(visit.id,'business.visit.assign'),1);
  const assignedReplay=await call('POST',visits,owner,interval,hdr(k));assert.deepEqual([assignedReplay.status,assignedReplay.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  // Job status writer returns exactly the canonical partial projection,
  // including no-op replay without a second audit.
  const scheduled=assertStatus(await call('PATCH',upper+'/status',owner,{status:'scheduled'}),200);
  assert.deepEqual(Object.keys(scheduled).sort(),['companyId','completedAt','id','status']);assert.equal(scheduled.status,'scheduled');
  assert.deepEqual(assertStatus(await call('PATCH',path+'/status',owner,{status:'scheduled'}),200),scheduled);
  assert.equal(await auditCount(job,'business.job.transition'),1);
  const page=assertStatus(await call('GET',visits+'?limit=1',owner),200);assert.deepEqual(page.map(v=>v.id),[visit.id]);
  assert.deepEqual(assertStatus(await call('GET','/me/visits',staff),200).map(v=>[v.id,v.title,v.jobStatus]),[[visit.id,'Regular clean','scheduled']]);
  assert.deepEqual(assertStatus(await call('GET','/me/visits',otherStaff),200),[]);
  const mine='/me/visits/'+job+'/'+visit.id+'/status';
  assert.equal((await call('PATCH',mine,otherStaff,{status:'arrived'})).status,404);
  assert.equal((await call('PATCH',mine,betaStaff,{status:'arrived'})).status,404);
  const arrived=assertStatus(await call('PATCH',mine,staff,{status:'arrived'}),200);assert.equal(arrived.status,'arrived');
  assert.deepEqual(assertStatus(await call('PATCH',mine,staff,{status:'arrived'}),200),arrived);
  await queryAsCompany(A,()=>db.query("UPDATE workforce_staff_credentials SET revoked_at=now(),revoked_by='a-owner' WHERE id=$1",[credential.rows[0].id]));
  const deniedStart=await call('PATCH',mine,staff,{status:'in_progress'});assert.deepEqual([deniedStart.status,deniedStart.body.code],[409,'STAFF_COMPETENCY_REQUIRED']);
  assert.equal((await db.query('SELECT status FROM visits WHERE id=$1',[visit.id])).rows[0].status,'arrived');
  assert.equal(await auditCount(visit.id,'business.visit.transition'),1);
  assert.equal((await call('PATCH',mine,staff,{status:'completed'})).body.code,'INVALID_REQUEST');
  assert.equal((await call('GET','/jobs',staff)).status,403);
  // Receipt privilege and tenant boundary (including retained history down).
  const grants=(await db.query("SELECT relforcerowsecurity AS forced,has_table_privilege('desk_app','public.api_v1_visit_creation_receipts','SELECT') AS can_read,has_table_privilege('desk_app','public.api_v1_visit_creation_receipts','INSERT') AS can_insert,has_table_privilege('desk_app','public.api_v1_visit_creation_receipts','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS broad FROM pg_class WHERE oid='public.api_v1_visit_creation_receipts'::regclass")).rows[0];
  assert.deepEqual(grants,{forced:true,can_read:true,can_insert:true,broad:false});
  await db.query('BEGIN');await db.query('SET LOCAL ROLE desk_app');await db.query("SELECT set_config('app.company_id',$1,true)",[B]);
  try{
    assert.equal((await db.query('SELECT idempotency_key FROM api_v1_visit_creation_receipts WHERE company_id=$1',[A])).rowCount,0);
    await assert.rejects(db.query("INSERT INTO api_v1_visit_creation_receipts(company_id,idempotency_key,job_id,visit_id,request_hash,visit_created_at) VALUES($1,$2,$3,$4,repeat('a',64),now())",[A,key(),job,visit.id]),e=>e.code==='42501');
  }finally{await db.query('ROLLBACK');}
  await assert.rejects(db.query(readMigration('0100_api_v1_visit_creation_receipts','down')),e=>e.code==='55000');await db.query('ROLLBACK');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_v1_visit_creation_receipts WHERE company_id=$1',[A])).rows[0].n,4);
}finally{await close();}
console.log('API_V1_JOBS_OK');
