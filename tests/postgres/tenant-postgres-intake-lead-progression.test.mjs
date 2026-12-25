// Disposable real PostgreSQL acceptance for the existing native lead store.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createPostgresLeadInboxStore } from '../../server/connectors/leads/intake-lead-pg.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const lead=(ref)=>({source:'web_form',sourceRef:ref,origin:'website',name:'Synthetic enquiry',email:ref+'@example.test',message:'Request for a quote',receivedAt:'2026-12-15T00:00:00Z'});
const command=(target='qualified',revision=0)=>({operationId:randomUUID(),target,expectedRevision:revision,reason:'Verified with customer'});
const deny=(p,code)=>assert.rejects(p,e=>e.code===code);

test('lead progression: disabled legacy reads, migrations, current membership, concurrent CAS, durable replay and tenant isolation', {skip:!enabled,timeout:90000},async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url});
 await db.connect();
 try {
  await ensureRestrictedRole(db);
  // Only the unrelated canonical base-schema tables are stubbed; actual production RLS,
  // membership function, inbox migration, lifecycle migration and native store are used.
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL,is_deleted boolean NOT NULL,name varchar NOT NULL);
    CREATE TABLE user_company_memberships(company_id uuid NOT NULL,user_id varchar NOT NULL REFERENCES users(id),role text NOT NULL,PRIMARY KEY(company_id,user_id));
    CREATE TABLE audit_logs(company_id uuid,user_id varchar,action text,resource_type text,resource_id text,metadata jsonb,severity text);
    GRANT USAGE ON SCHEMA public TO desk_app;
    INSERT INTO users VALUES ('a-owner',true,false,'A owner'),('a-member',true,false,'A member'),('b-owner',true,false,'B owner');
  `);
  await db.query("INSERT INTO user_company_memberships VALUES($1,'a-owner','owner'),($1,'a-member','member'),($2,'b-owner','owner')",[A,B]);
  for(const migration of ['0036_bridges_and_intake_leads','0037_intake_lead_origin','0050_business_api_authority']) await db.query(readMigration(migration));
  const legacy=createPostgresLeadInboxStore({pool,progressionEnabled:false});
  const a=(await legacy.save(A,lead('alpha'))).leadId;
  const b=(await legacy.save(B,lead('beta'))).leadId;
  assert.equal((await legacy.listForActor(A,'a-owner',10))[0].lifecycleState,undefined);
  const legacyExact=await legacy.findForActor(A,'a-owner',a);
  assert.equal(legacyExact.id,a);assert.equal(legacyExact.companyId,A);
  assert.equal(legacyExact.lifecycleState,undefined);assert.equal(legacyExact.lifecycleRevision,undefined);
  assert.equal(await legacy.findForActor(A,'a-owner',b),null);
  await deny(legacy.findForActor(A,'a-member',a),'forbidden');
  await deny(legacy.transition(A,'a-owner',a,command()),'progression_disabled');
  await deny(legacy.listForActor(A,'a-member',10),'forbidden');
  // Empty rollback is safe, repeat apply does not duplicate records or policies.
  await db.query(readMigration('0066_intake_lead_progression'));
  await db.query(readMigration('0066_intake_lead_progression','down'));
  await db.query(readMigration('0066_intake_lead_progression'));
  await db.query(readMigration('0066_intake_lead_progression'));
  const live=createPostgresLeadInboxStore({pool,progressionEnabled:true});
  assert.equal((await live.listForActor(A,'a-owner',10))[0].lifecycleRevision,0);
  await deny(live.transition(A,'a-member',a,command()),'forbidden');
  await deny(live.transition(A,'b-owner',a,command()),'forbidden');
  await deny(live.transition(A,'a-owner',b,command()),'not_found');
  const op=command();
  const [first,second]=await Promise.all([live.transition(A,'a-owner',a,op),live.transition(A,'a-owner',a,op)]);
  assert.equal(Number(first.replayed)+Number(second.replayed),1);
  assert.equal(first.revision,1);assert.equal(second.revision,1);
  // Fresh store proves receipts are persisted, not a process-local map.
  const restarted=createPostgresLeadInboxStore({pool,progressionEnabled:true});
  assert.equal((await restarted.transition(A,'a-owner',a,op)).replayed,true);
  await deny(restarted.transition(A,'a-owner',a,{...op,reason:'Changed evidence'}),'operation_conflict');
  const competing=await Promise.allSettled([restarted.transition(A,'a-owner',a,command('decline',1)),restarted.transition(A,'a-owner',a,command('escalation',1))]);
  assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(competing.find(x=>x.status==='rejected').reason.code,'stale_revision');
  const read=await restarted.listForActor(A,'a-owner',10);
  assert.equal(read.length,1);assert.equal(read[0].id,a);assert.equal(read[0].lifecycleRevision,2);
  await deny(restarted.transition(A,'a-owner',a,command('qualified',2)),'unsupported_transition');
  assert.equal((await restarted.listForActor(B,'b-owner',10))[0].lifecycleRevision,0);
  const scoped=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  assert.equal((await scoped(B,c=>c.query('SELECT * FROM public.intake_lead_transition_receipts'))).rows.length,0);
  assert.equal((await scoped(A,c=>c.query('SELECT * FROM public.intake_lead_transition_receipts'))).rows.length,2);
  await assert.rejects(scoped(A,c=>c.query("DELETE FROM public.intake_lead_transition_receipts")),{code:'42501'});
  // The module can be disabled without losing operational evidence.
  assert.equal((await legacy.listForActor(A,'a-owner',10))[0].lifecycleRevision,undefined);
  await assert.rejects(db.query(readMigration('0066_intake_lead_progression','down')),/contains operational evidence/);
  await db.query('ROLLBACK');
  assert.equal((await restarted.listForActor(A,'a-owner',10))[0].lifecycleRevision,2);
  // The older canonical enquiry is reachable even outside the bounded newest list.
  // Add synthetic scratch-only data after existing count and receipt assertions.
  const newer=(await restarted.save(A,{...lead('newer'),receivedAt:'2026-12-16T00:00:00Z'})).leadId;
  const latest=await restarted.listForActor(A,'a-owner',1);
  assert.equal(latest.length,1);assert.equal(latest[0].id,newer);assert.notEqual(latest[0].id,a);
  const older=await restarted.findForActor(A,'a-owner',a);
  assert.equal(older.id,a);assert.equal(older.companyId,A);assert.equal(older.lifecycleRevision,2);
  assert.equal(await restarted.findForActor(A,'a-owner',randomUUID()),null);
  assert.equal(await restarted.findForActor(A,'a-owner',b),null);
  assert.equal(await restarted.findForActor(B,'b-owner',a),null);
  await deny(restarted.findForActor(A,'a-member',a),'forbidden');
  await deny(restarted.findForActor(A,'b-owner',a),'forbidden');
  const disabledOlder=await legacy.findForActor(A,'a-owner',a);
  assert.equal(disabledOlder.id,a);assert.equal(disabledOlder.lifecycleRevision,undefined);
 } finally {await pool.end();await db.end();await scratch.drop();}
});
