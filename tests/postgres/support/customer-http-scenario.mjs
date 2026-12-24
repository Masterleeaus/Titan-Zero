// Executed only by the disposable PostgreSQL acceptance test.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './tenancy-migration-chain.mjs';

assert.ok(enabled, 'Disposable PostgreSQL opt-in required');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const scratch = await createScratchDatabase();
const setup = new pg.Client({ connectionString: scratch.url });
let server, pool, authPool;
try {
  await setup.connect();
  await ensureRestrictedRole(setup);
  await setup.query(`CREATE TABLE users (
    id varchar PRIMARY KEY, name text NOT NULL DEFAULT '', is_active boolean NOT NULL DEFAULT true, is_deleted boolean NOT NULL DEFAULT false
  );
  CREATE TABLE companies (
    id uuid PRIMARY KEY, name text NOT NULL, created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE audit_logs (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(), user_id varchar REFERENCES users(id) ON DELETE SET NULL,
    action text NOT NULL, resource_type text, resource_id varchar, metadata jsonb,
    severity text NOT NULL DEFAULT 'info', created_at timestamp NOT NULL DEFAULT now()
  );`);
  await setup.query(readMigration('0017_user_company_memberships'));
  await setup.query(readMigration('0041_company_invitations'));
  await setup.query(readMigration('0041a_company_registry'));
  await setup.query(readMigration('0044_clients_properties'));
  await setup.query(readMigration('0044a_audit_company_scope'));
  await setup.query(readMigration('0050_business_api_authority'));
  await setup.query("INSERT INTO companies(id,name) VALUES ($1,'Alpha'),($2,'Beta')", [A,B]);
  await setup.query("INSERT INTO users(id) VALUES ('a-owner'),('a-member'),('b-owner'),('revoked'),('suspended'),('deleted'),('race-read'),('race-write'),('race-delete')");
  await setup.query("UPDATE users SET is_active=false WHERE id='suspended'");
  await setup.query("UPDATE users SET is_deleted=true WHERE id='deleted'");
  await setup.query(`INSERT INTO user_company_memberships(user_id, company_id, role) VALUES
    ('a-owner',$1,'owner'),('a-member',$1,'member'),('b-owner',$2,'owner'),
    ('revoked',$1,'member'),('suspended',$1,'owner'),('deleted',$1,'owner'),('race-read',$1,'member'),('race-write',$1,'member'),('race-delete',$1,'admin')`, [A,B]);

  // The child is isolated from any deployment connection configuration.
  process.env.DATABASE_URL = scratch.url;
  delete process.env.AUTH_DATABASE_URL;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'disposable-customer-http-test-secret';
  process.env.DESK_APP_DB_ROLE = 'desk_app';
  const database = await import('../../../server/db.ts');
  pool = database.pool;
  authPool = database.authPool;
  const { generateShortAccessToken } = await import('../../../server/middleware/auth.ts');
  const { registerClientRoutes } = await import('../../../server/routes/core/client-routes.ts');
  const { preserveNativeContactsAuth } = await import('../../../server/plugins/team-management-adapter.ts');
  const app = express();
  app.use(express.json());
  let legacyAdapterCalls = 0;
  // If native CRUD ever runs through the optional legacy adapter, this fake
  // substitutes an invalid parent token and the real native auth must fail.
  app.use('/api', preserveNativeContactsAuth((req, _res, next) => {
    legacyAdapterCalls++;
    req.headers.authorization = 'Bearer synthetic-invalid-parent';
    next();
  }));
  app.get('/api/synthetic-adapter-probe', (_req, res) => res.json({ok:true}));
  registerClientRoutes(app);
  server = await new Promise((resolve,reject) => {
    const s = app.listen(0,'127.0.0.1',()=>resolve(s));
    s.once('error',reject);
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const token = (user, company) => generateShortAccessToken(user,'admin',company);
  const owner = token('a-owner',A), member = token('a-member',A), other = token('b-owner',B);
  const revoked = token('revoked',A);
  async function call(method,path,auth,body,expected) {
    const response = await fetch(base+path,{
      method, headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    const data = await response.json();
    assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(data));
    assert.equal(response.headers.get('cache-control'),'no-store',method+' '+path+' must not be cached');
    return data;
  }
  const probe = await fetch(base+'/api/synthetic-adapter-probe');
  assert.equal(probe.status,200);
  assert.equal(legacyAdapterCalls,1,'fake adapter installed on a non-customer path');
  const clients = '/api/desk/clients';
  await call('GET',clients,null,undefined,401);
  await call('GET',clients,'invalid-token',undefined,403);
  await call('GET',clients,token('a-owner',B),undefined,403);
  await call('GET',clients,token('suspended',A),undefined,403);
  await call('GET',clients,token('deleted',A),undefined,403);
  await call('GET',clients,revoked,undefined,200);
  await setup.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
  await call('GET',clients,revoked,undefined,403);
  await call('POST',clients,member,{name:'Forged',companyId:B},400);
  const a=(await call('POST',clients,member,{name:'Alpha customer'},201)).data;
  const b=(await call('POST',clients,other,{name:'Beta customer'},201)).data;
  const path=clients+'/'+a.id;
  const props=path+'/properties';
  assert.equal(a.companyId,A);
  assert.equal(b.companyId,B);
  assert.deepEqual((await call('GET',clients+'?companyId='+B,owner,undefined,200)).data.map(row=>row.id),[a.id]);
  await call('GET',path,other,undefined,404);
  await call('PATCH',path,other,{name:'Cross-company'},404);
  await call('DELETE',path,other,undefined,404);
  await call('PATCH',path,member,{name:'Alpha edited'},200);
  // Simulate a committed revocation/downgrade after the separate middleware
  // membership query has returned, but before the real record transaction.
  const originalQuery = pool.query;
  async function raceMembership(actor, change, request) {
    let intercepted = false;
    pool.query = async function (...args) {
      const result = await originalQuery.apply(this,args);
      if (!intercepted && typeof args[0] === 'string' && args[0].includes('FROM public.user_company_memberships m') && args[1]?.[0] === actor) {
        intercepted = true;
        await setup.query(change,[actor,A]);
      }
      return result;
    };
    try { await request(); assert.equal(intercepted,true); }
    finally { pool.query = originalQuery; }
  }
  await raceMembership('race-read',"DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",
    () => call('GET',path,token('race-read',A),undefined,403));
  await raceMembership('race-write',"DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",
    () => call('POST',clients,token('race-write',A),{name:'Must not be created'},403));
  await raceMembership('race-delete',"UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",
    () => call('DELETE',path,token('race-delete',A),undefined,403));
  assert.equal((await setup.query("SELECT count(*)::int AS n FROM clients WHERE company_id=$1",[A])).rows[0].n,1);

  await call('POST',props,other,{address:'Cross-company'},404);
  const property=(await call('POST',props,member,{address:'1 Test Street'},201)).data;
  const propertyPath=props+'/'+property.id;
  assert.equal(property.clientId,a.id);
  assert.deepEqual((await call('GET',props,owner,undefined,200)).data.map(row=>row.id),[property.id]);
  assert.equal((await call('GET',path,owner,undefined,200)).data.properties[0].id,property.id);
  await call('GET',props,other,undefined,404);
  await call('PATCH',propertyPath,other,{address:'Cross-company'},404);
  await call('DELETE',propertyPath,other,undefined,404);
  await call('PATCH',propertyPath,member,{address:'2 Test Street'},200);
  await call('DELETE',propertyPath,member,undefined,403);
  await call('DELETE',path,member,undefined,403);
  await call('DELETE',propertyPath,owner,undefined,200);
  await call('DELETE',path,owner,undefined,200);
  await call('GET',path,owner,undefined,404);
  const logs = (await setup.query("SELECT company_id::text AS company, action, resource_id FROM audit_logs ORDER BY action,resource_id")).rows;
  assert.equal(logs.length,7);
  assert.equal(logs.filter(row=>row.company===A).length,6);
  assert.deepEqual(logs.filter(row=>row.company===A).map(row=>row.action).sort(),[
    'client.create','client.delete','client.update','property.create','property.delete','property.update',
  ]);
  assert.deepEqual(logs.filter(row=>row.company===B),[{company:B,action:'client.create',resource_id:b.id}]);
  assert.equal(legacyAdapterCalls,1,'all native customer calls bypass the parent-token adapter');
  console.log('CUSTOMER_HTTP_ACCEPTANCE_OK');
} finally {
  if (server) await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  if (authPool && authPool!==pool) await authPool.end();
  if (pool) await pool.end();
  await setup.end();
  await scratch.drop();
}
