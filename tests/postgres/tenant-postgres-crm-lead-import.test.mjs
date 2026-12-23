// Disposable real PostgreSQL acceptance for #1358: old CRM leads copied into the native Lead Inbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { createPostgresLeadInboxStore } from '../../server/connectors/leads/intake-lead-pg.ts';
import { importCrmLeads, undoCrmImport } from '../../server/connectors/leads/crm-lead-import.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';

test('CRM import: per-company copy, same-customer link, idempotent repeat, unassigned rows left, tenant isolation and safe undo', {skip:!enabled,timeout:90000},async()=>{
 const scratch=await createScratchDatabase();
 const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url});
 await db.connect();
 try {
  await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL,is_deleted boolean NOT NULL,name varchar NOT NULL);
    CREATE TABLE user_company_memberships(company_id uuid NOT NULL,user_id varchar NOT NULL REFERENCES users(id),role text NOT NULL,PRIMARY KEY(company_id,user_id));
    CREATE TABLE audit_logs(company_id uuid,user_id varchar,action text,resource_type text,resource_id text,metadata jsonb,severity text);
    GRANT USAGE ON SCHEMA public TO desk_app;
    CREATE TABLE leads(id varchar PRIMARY KEY,user_id varchar NOT NULL,company_id uuid,first_name text,last_name text,phone text NOT NULL,email text,company text,ai_summary text,stage text NOT NULL DEFAULT 'new',created_at timestamp NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('a-owner',true,false,'A owner');`);
  await db.query("INSERT INTO user_company_memberships VALUES($1,'a-owner','owner')",[A]);
  for(const m of ['0036_bridges_and_intake_leads','0037_intake_lead_origin','0050_business_api_authority','0066_intake_lead_progression']) await db.query(readMigration(m));
  const ids=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  await db.query(`INSERT INTO leads(id,user_id,company_id,first_name,last_name,phone,email,ai_summary,stage,created_at) VALUES
    ($1,'u',$5,'Sam','Lee','0400 111 222','sam@example.test','Bond clean','hot','2026-12-01'),
    ($2,'u',$5,'Sam','L','0400111222','SAM@example.test',null,'new','2026-12-02'),
    ($3,'u',$6,'Bo','Kim','0400333444',null,null,'new','2026-12-03'),
    ($4,'u',null,'No','Company','0400555666',null,null,'new','2026-12-04')`,[...ids,A,B]);
  const store=createPostgresLeadInboxStore({pool,progressionEnabled:true});

  const dry=await importCrmLeads({legacy:db,store,companyId:A,apply:false});
  assert.deepEqual([dry.found,dry.wouldCreate,dry.created,dry.unassignedCompanyCount],[2,2,0,1]);
  assert.equal((await db.query('SELECT count(*)::int n FROM intake_leads')).rows[0].n,0,'dry run writes nothing');

  const first=await importCrmLeads({legacy:db,store,companyId:A,apply:true});
  assert.deepEqual([first.created,first.alreadyImported,first.skipped.length],[2,0,0]);
  const rows=(await db.query("SELECT id,source,source_ref,customer_lead_id,company_id FROM intake_leads ORDER BY received_at")).rows;
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>r.source==='crm_import'&&r.company_id===A));
  assert.deepEqual(rows.map(r=>r.source_ref),[ids[0],ids[1]]);
  assert.equal(rows[1].customer_lead_id,rows[0].id,'same email links the second copy to the first customer');

  const again=await importCrmLeads({legacy:db,store,companyId:A,apply:true});
  assert.deepEqual([again.created,again.alreadyImported],[0,2]);
  assert.equal((await db.query('SELECT count(*)::int n FROM leads')).rows[0].n,4,'legacy rows are untouched');
  assert.equal((await db.query('SELECT count(*)::int n FROM intake_leads WHERE company_id=$1',[B])).rows[0].n,0,'company B is not touched by A');

  // A triaged copy survives undo; untriaged copies go. Company B's own import is unaffected by A's undo.
  await importCrmLeads({legacy:db,store,companyId:B,apply:true});
  await db.query("UPDATE intake_leads SET lifecycle_state='qualified',lifecycle_revision=1 WHERE id=$1",[rows[0].id]);
  assert.deepEqual(await undoCrmImport(pool,A),{removed:1,keptTriaged:1});
  assert.equal((await db.query('SELECT count(*)::int n FROM intake_leads WHERE company_id=$1',[B])).rows[0].n,1);
  assert.deepEqual(await undoCrmImport(pool,A),{removed:0,keptTriaged:1});
 } finally {
  await pool.end(); await db.end(); await scratch.drop();
 }
});
