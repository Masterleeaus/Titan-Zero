import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFileSync} from 'node:fs';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createAutonomyEvidenceReader,createAutonomySupervisionReader,createAutonomyReviewSnapshotReader} from '../../server/modules/approvals/earned-autonomy-evidence-pg.ts';
import {summarizeAutonomyEvidence,qualifySupervision} from '../../server/modules/approvals/earned-autonomy.ts';
import {createAutonomyLifecycle} from '../../server/modules/approvals/earned-autonomy-lifecycle.ts';
import {createAutonomyLifecycleTransaction} from '../../server/modules/approvals/earned-autonomy-lifecycle-pg.ts';
import {createReviewedGrantService,assessReviewedGrant} from '../../server/modules/approvals/earned-autonomy-grants.ts';
import {createReviewedGrantTransaction} from '../../server/modules/approvals/earned-autonomy-grants-pg.ts';
import {createAutonomyDashboardReader} from '../../server/modules/approvals/earned-autonomy-dashboard.ts';
import {createAutonomyVerification} from '../../server/modules/approvals/earned-autonomy-verification.ts';
import {createAutonomyVerificationTransaction} from '../../server/modules/approvals/earned-autonomy-verification-pg.ts';
import {autonomySnapshotDigest} from '../../server/modules/approvals/earned-autonomy-review.ts';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
test('draft autonomy evidence: tenant isolation, immutable identity, revision correction and owner verification', {skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 await db.connect();
 try {
  await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE companies(id uuid PRIMARY KEY);
    CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false,name text NOT NULL DEFAULT '');
    CREATE TABLE user_company_memberships(user_id varchar REFERENCES users(id),company_id uuid REFERENCES companies(id),role text,PRIMARY KEY(user_id,company_id));
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid,user_id varchar,action text,resource_type text,resource_id varchar,metadata jsonb,severity text);
    GRANT USAGE ON SCHEMA public TO desk_app;`);
  await db.query('INSERT INTO companies VALUES($1),($2)',[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('member-a'),('owner-b')");
  await db.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('member-a',$1,'member'),('owner-b',$2,'owner')",[A,B]);
  await db.query(readMigration('0050_business_api_authority'));
  await db.query(readFileSync(new URL('../../migrations/archive/DRAFT_autonomy_output_evidence.sql',import.meta.url),'utf8'));
  const scope={companyId:A,domain:'quotes',action:'draft',risk:'low',policyRevision:'v1'};
  const register=(co,id)=>db.query("INSERT INTO autonomy_output_evidence(company_id,domain,action,risk,policy_revision,output_id,output_version,observed_at,final,supervised) VALUES($1,'quotes','draft','low','v1',$2,'v1',now()-interval '31 days',true,true)",[co,id]);
  for(let i=0;i<20;i++)await register(A,'o'+i);
  await register(B,'o0');
  await assert.rejects(register(A,'o0'),{code:'23505'});
  const reader=createAutonomyEvidenceReader(pool);
  assert.equal((await reader(scope)).length,20);
  assert.equal((await reader({...scope,companyId:B})).length,1);
  const verifySql="SELECT public.verify_autonomy_output($1,$2,'quotes','draft','low','v1',$3,$4,$5,$6) AS revision";
  const verify=(co,actor,id,version,expected,verdict)=>withTenant(pool,co,client=>client.query(verifySql,[co,actor,id,version,expected,verdict]),{appRole:'desk_app'});
  // Draft has no verification permission until a trusted route is implemented.
  await assert.rejects(verify(A,'owner-a','o0','v1',0,'correct'),{code:'42501'});
  // Explicit fixture-only grant to exercise the SQL contract.
  await db.query('GRANT EXECUTE ON FUNCTION public.verify_autonomy_output(uuid,text,text,text,text,text,text,text,integer,text) TO desk_app');
  await assert.rejects(verify(A,'member-a','o0','v1',0,'correct'),{code:'42501'});
  await assert.rejects(verify(A,'owner-b','o0','v1',0,'correct'),{code:'42501'});
  await assert.rejects(verify(A,'owner-a','o0','v2',0,'correct'),{code:'40001'});
  for(let i=0;i<20;i++)await verify(A,'owner-a','o'+i,'v1',0,'correct');
  const advisory=summarizeAutonomyEvidence(scope,'non_transfer',await reader(scope),new Date());
  assert.equal(advisory.evidenceThresholdsMet,true);assert.equal(advisory.supervisionIntervalRequired,true);assert.equal(advisory.grantReady,false);
  // Bound epochs and receipts are tenant scoped; the historical unbound records
  // remain advisory only. No writer privileges are granted to desk_app.
  const epochScope={...scope,action:'schedule'};
  const createEpoch=(co,id)=>db.query("INSERT INTO autonomy_supervision_epochs VALUES($1,'quotes','schedule','low','v1',$2,'active',now()-interval '31 days',now())",[co,id]);
  await createEpoch(A,'epoch-a');
  await createEpoch(B,'epoch-b');
  await assert.rejects(createEpoch(A,'epoch-duplicate'),{code:'23505'});
  const supervision=createAutonomySupervisionReader(pool);
  const snapshotReader=createAutonomyReviewSnapshotReader(pool);
  const emptySnapshot=await snapshotReader(epochScope);
  assert.equal(emptySnapshot.epoch.id,'epoch-a');
  assert.deepEqual(emptySnapshot.evidence,[]);
  const epoch=await supervision(epochScope);
  assert.equal(epoch.id,'epoch-a');
  assert.equal((await supervision({...epochScope,companyId:B})).id,'epoch-b');
  const bound=(co,id,ep,receipt,producer='agent-a')=>db.query("INSERT INTO autonomy_output_evidence(company_id,domain,action,risk,policy_revision,output_id,output_version,observed_at,final,supervised,supervision_epoch_id,producer_id,source_receipt_id,source_validated) VALUES($1,'quotes','schedule','low','v1',$2,'v1',(SELECT started_at FROM autonomy_supervision_epochs WHERE company_id=$1 AND epoch_id=$3),true,true,$3,$4,$5,true)",[co,id,ep,producer,receipt]);
  for(let i=0;i<20;i++)await bound(A,'b'+i,'epoch-a','receipt-'+i);
  await assert.rejects(bound(A,'duplicate','epoch-a','receipt-0'),{code:'23505'});
  await assert.rejects(db.query("INSERT INTO autonomy_output_evidence(company_id,domain,action,risk,policy_revision,output_id,output_version,observed_at,final,supervised,supervision_epoch_id,producer_id,source_receipt_id) VALUES($1,'quotes','schedule','low','v1','foreign','v1',now(),true,true,'epoch-b','agent-a','other')",[A]),{code:'23503'});
  await bound(A,'self','epoch-a','self','owner-a');
  await assert.rejects(withTenant(pool,A,c=>c.query("SELECT public.verify_autonomy_output($1,'owner-a','quotes','schedule','low','v1','self','v1',0,'correct')",[A]),{appRole:'desk_app'}),{code:'42501'});
  const boundRows=await reader(epochScope);
  assert.equal(boundRows.length,21);
  assert.equal(boundRows[0].supervisionEpochId,'epoch-a');
  assert.equal(qualifySupervision(epochScope,'non_transfer',boundRows,epoch,new Date()).qualifiedForOwnerReview,false);
  for(let i=0;i<20;i++){
   await withTenant(pool,A,c=>c.query("SELECT public.verify_autonomy_output($1,'owner-a','quotes','schedule','low','v1',$2,'v1',0,'correct')",[A,'b'+i]),{appRole:'desk_app'});
  }
  await db.query("UPDATE autonomy_supervision_epochs SET observed_through=clock_timestamp() WHERE company_id=$1 AND epoch_id='epoch-a'",[A]);
  const snapshot=await snapshotReader(epochScope);
  assert.equal(snapshot.epoch.id,'epoch-a');
  assert.equal(snapshot.evidence.length,21);
  const foreignSnapshot=await snapshotReader({...epochScope,companyId:B});
  assert.equal(foreignSnapshot.epoch.id,'epoch-b');
  assert.deepEqual(foreignSnapshot.evidence,[]);
  const qualified=qualifySupervision(epochScope,'non_transfer',snapshot.evidence,snapshot.epoch,new Date());
  assert.equal(qualified.qualifiedForOwnerReview,true);
  assert.equal(qualified.correctOutputs,20);
  await assert.rejects(withTenant(pool,A,c=>c.query("UPDATE autonomy_supervision_epochs SET status='active' WHERE company_id=$1",[A]),{appRole:'desk_app'}),{code:'42501'});
  await db.query("UPDATE autonomy_supervision_epochs SET status='revoked' WHERE company_id=$1 AND epoch_id='epoch-a'",[A]);
  assert.equal(await supervision(epochScope),null);
  const revokedSnapshot=await snapshotReader(epochScope);
  assert.equal(revokedSnapshot.epoch,null);
  assert.equal(revokedSnapshot.evidence.length,21);
  assert.equal(qualifySupervision(epochScope,'non_transfer',revokedSnapshot.evidence,revokedSnapshot.epoch,new Date()).qualifiedForOwnerReview,false);

  // Exercise the complete draft lifecycle through actual SQL adapters. Only this
  // disposable fixture grants the privileged functions to the restricted role.
  const lifecycleScope={...scope,action:'lifecycle'};
  const from=new Date(Date.now()-31*86400000).toISOString();
  const sources={
   async outcome(client,s,ref){
    if(ref==='missing')return null;
    const replay=ref==='replay-new-epoch';
    return {scope:s,effect:'non_transfer',epochId:replay?'epoch-l2':'epoch-l1',outputId:ref,outputVersion:'v1',
     producerId:'agent-l',receiptId:replay?'receipt-o0':'receipt-'+ref,observedAt:from,actualEffect:true,final:true,supervised:true,
     policyCompliant:ref!=='corrected',corrected:ref==='corrected',reversed:false,sourceDigest:'a'.repeat(64)};
   },
   async continuity(client,s,ref){
    const end=new Date().toISOString();
    return {scope:s,epochId:'epoch-l1',observationId:ref,observerId:'independent-observer',sourceDigest:ref==='gap'?'b'.repeat(64):'c'.repeat(64),
      observedFrom:ref==='gap'?new Date(Date.parse(from)+1000).toISOString():from,
      observedThrough:end,continuous:true,independent:true,interrupted:false};
   }
  };
  const lifecycle=createAutonomyLifecycle(createAutonomyLifecycleTransaction(pool,sources));
  await assert.rejects(lifecycle.record(lifecycleScope,'o0'),{code:'42501'});
  await db.query('GRANT EXECUTE ON FUNCTION public.record_autonomy_outcome(uuid,text,text,text,text,text,text,text,text,text,timestamptz,boolean) TO desk_app');
  await db.query('GRANT EXECUTE ON FUNCTION public.advance_autonomy_supervision(uuid,text,text,text,text,text,text,text,text,timestamptz,timestamptz) TO desk_app');
  await db.query('GRANT EXECUTE ON FUNCTION public.interrupt_autonomy_supervision(uuid,text,text,text,text,text,text,text) TO desk_app');
  assert.equal(await lifecycle.record(lifecycleScope,'missing'),'unqualified_source');
  for(let i=0;i<20;i++)assert.equal(await lifecycle.record(lifecycleScope,'o'+i),'recorded');
  assert.equal(await lifecycle.record(lifecycleScope,'o0'),'duplicate');
  assert.equal(await lifecycle.record(lifecycleScope,'corrected'),'recorded');
  const before=await snapshotReader(lifecycleScope);
  assert.equal(before.epoch.startedAt,from);assert.equal(before.epoch.observedThrough,from);
  assert.equal(before.evidence.length,21);
  assert.equal(before.evidence.every(e=>e.verdict==='unconfirmed'),true);
  const verifyLife=(id,version,rev,verdict)=>withTenant(pool,A,c=>c.query("SELECT public.verify_autonomy_output($1,'owner-a','quotes','lifecycle','low','v1',$2,$3,$4,$5)",[A,id,version,rev,verdict]),{appRole:'desk_app'});
  const verification=createAutonomyVerification(createAutonomyVerificationTransaction(pool,(client,s,e)=>sources.outcome(client,s,e.outputId)));
  const verificationBody=(row,verdict='correct',expectedRevision=0)=>({domain:lifecycleScope.domain,action:lifecycleScope.action,risk:lifecycleScope.risk,
    policyRevision:lifecycleScope.policyRevision,outputId:row.outputId,outputVersion:row.outputVersion,expectedRevision,verdict});
  const initialRow=before.evidence.find(e=>e.outputId==='o0');
  assert.equal((await verification.verify(A,'member-a',verificationBody(initialRow))).kind,'forbidden');
  assert.equal((await verification.verify(B,'owner-b',verificationBody(initialRow))).kind,'conflict');
  for(const row of before.evidence.filter(e=>e.outputId!=='corrected'))
   assert.deepEqual(await verification.verify(A,'owner-a',verificationBody(row)),{kind:'recorded',revision:1});
  assert.equal((await verification.verify(A,'owner-a',verificationBody(initialRow))).kind,'conflict');
  assert.equal((await verification.verify(A,'owner-a',verificationBody(before.evidence.find(e=>e.outputId==='corrected')))).kind,'source_unverified');
  const corrected=before.evidence.find(e=>e.outputId==='corrected');
  await assert.rejects(verifyLife(corrected.outputId,corrected.outputVersion,0,'correct'),{code:'42501'});
  // A grant cannot be recorded from mere elapsed wall-clock time.
  const maxExpiry=new Date(Date.now()+86400000).toISOString();
  const policy={scope:lifecycleScope,effect:'non_transfer',constraintsDigest:'d'.repeat(64),maxLevel:'auto',maxActions:5,latestExpiry:maxExpiry};
  const grantService=createReviewedGrantService(createReviewedGrantTransaction(pool,async()=>policy));
  const requestFor=snap=>({grantId:'review-1',expectedSnapshotDigest:autonomySnapshotDigest(lifecycleScope,'non_transfer',snap.evidence,snap.epoch),
    expectedConstraintsDigest:policy.constraintsDigest,maxLevel:'auto',maxActions:3,expiresAt:maxExpiry,confirmed:true});
  assert.equal(await grantService.record(lifecycleScope,'owner-a',requestFor(await snapshotReader(lifecycleScope))),null);
  await assert.rejects(lifecycle.observe(lifecycleScope,'gap'),{code:'40001'});
  assert.equal(await lifecycle.observe(lifecycleScope,'observation-1'),'recorded');
  const qualifiedLife=await snapshotReader(lifecycleScope);
  assert.equal(qualifySupervision(lifecycleScope,'non_transfer',qualifiedLife.evidence,qualifiedLife.epoch,new Date()).qualifiedForOwnerReview,true);
  const decision=requestFor(qualifiedLife);
  assert.equal(await grantService.record(lifecycleScope,'admin-a',decision),null);
  await assert.rejects(grantService.record(lifecycleScope,'owner-a',decision),{code:'42501'});
  await db.query('GRANT EXECUTE ON FUNCTION public.record_reviewed_autonomy_grant(uuid,text,text,text,text,text,text,text,text,text,text,integer,timestamptz) TO desk_app');
  await db.query('GRANT EXECUTE ON FUNCTION public.revoke_reviewed_autonomy_grant(uuid,text,text,text,text,text,text) TO desk_app');
  const grant=await grantService.record(lifecycleScope,'owner-a',decision);
  assert.equal(grant.grantId,'review-1');
  assert.equal(assessReviewedGrant(lifecycleScope,grant,policy,qualifiedLife,true,new Date()).eligibleForPolicyReview,true);
  assert.equal(assessReviewedGrant(lifecycleScope,grant,policy,qualifiedLife,true,new Date()).authorityGranted,false);
  const readGrant=(co)=>withTenant(pool,co,c=>c.query("SELECT status,revocation_reason FROM public.autonomy_reviewed_grants WHERE company_id=$1 AND action='lifecycle'",[co]),{appRole:'desk_app'});
  assert.equal((await readGrant(B)).rows.length,0);
  assert.equal((await readGrant(A)).rows[0].status,'recorded');
  const first=qualifiedLife.evidence.find(e=>e.outputId==='o0');
  await verifyLife(first.outputId,first.outputVersion,1,'revoked');
  const regressed=await snapshotReader(lifecycleScope);
  const dashboard=createAutonomyDashboardReader(pool);
  assert.equal((await dashboard.read(A,'admin-a')).kind,'forbidden');
  const dashboardA=await dashboard.read(A,'owner-a'),dashboardB=await dashboard.read(B,'owner-b');
  assert.equal(dashboardA.kind,'ok');assert.equal(dashboardA.view.state,'available');assert.equal(dashboardA.view.authorityGranted,false);
  assert.ok(dashboardA.view.rows.some(r=>r.action==='lifecycle'&&r.status==='unclassified'&&r.historicalOutputs===21));
  assert.equal(dashboardB.kind,'ok');assert.equal(dashboardB.view.rows.some(r=>r.action==='lifecycle'),false);
  assert.equal(regressed.epoch,null);
  assert.equal((await readGrant(A)).rows[0].status,'revoked');
  assert.equal((await readGrant(A)).rows[0].revocation_reason,'epoch_interrupted');
  assert.equal(assessReviewedGrant(lifecycleScope,grant,policy,regressed,true,new Date()).eligibleForPolicyReview,false);
  // A reused source receipt cannot earn another credit in a new epoch.
  await assert.rejects(lifecycle.record(lifecycleScope,'replay-new-epoch'),{code:'23505'});
  assert.equal((await snapshotReader(lifecycleScope)).epoch,null);

  // A reused logical ID does not carry verification into another policy scope.
  for (const scopeChange of [{domain:'jobs'},{action:'review'},{risk:'medium'},{policyRevision:'v2'}]) {
   const other={...scope,...scopeChange};
   await db.query(`INSERT INTO autonomy_output_evidence(company_id,domain,action,risk,policy_revision,output_id,output_version,observed_at,final,supervised)
    VALUES($1,$2,$3,$4,$5,'o0','v1',now()-interval '31 days',true,true)`,[A,other.domain,other.action,other.risk,other.policyRevision]);
   const records=await reader(other);
   assert.equal(records.length,1);
   assert.equal(records[0].outputId,'o0');
   assert.equal(records[0].verdict,'unconfirmed');
   assert.equal(records[0].verifier,null);
   assert.equal(records[0].verifiedAt,null);
   assert.equal(summarizeAutonomyEvidence(other,'non_transfer',records,new Date()).correctOutputs,0);
  }
  assert.equal(summarizeAutonomyEvidence(scope,'non_transfer',await reader(scope),new Date()).correctOutputs,20);
  const race=await Promise.allSettled([verify(A,'owner-a','o0','v1',1,'revoked'),verify(A,'admin-a','o0','v1',1,'revoked')]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  const result=summarizeAutonomyEvidence(scope,'non_transfer',await reader(scope),new Date());
  assert.equal(result.correctOutputs,19);assert.equal(result.reason,'unresolved_evidence');
  assert.equal((await db.query("SELECT count(*)::int AS count FROM autonomy_output_verifications WHERE company_id=$1 AND action='draft'",[A])).rows[0].count,21);
  await assert.rejects(withTenant(pool,A,c=>c.query("UPDATE autonomy_output_verifications SET verdict='correct' WHERE company_id=$1",[A]),{appRole:'desk_app'}),{code:'42501'});
 }finally{await pool.end();await db.end();await scratch.drop();}
});
