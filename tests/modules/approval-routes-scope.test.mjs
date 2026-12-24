// Approval routes company scope: the tenant comes only from res.locals.companyId.
// Body, query and params must never choose the company. No database is used:
// the service is a recording stub, and auth and audit logging are replaced.

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import express from 'express';

const AUDIT_STUB = 'export async function logAuditEvent() {}';
const AUTH_STUB = `
export function requireRole() { return (req, res, next) => next(); }
`;
const HOOK = `
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
let stubs = [];
export function initialize(data) { stubs = data.stubs; }
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('.')) {
    const hit = stubs.find(([suffix]) => specifier.endsWith(suffix));
    if (hit) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hit[1]), format: 'module', shortCircuit: true };
    }
    if (!/\\.[cm]?[jt]s$/.test(specifier)) {
      for (const candidate of [specifier + '.ts', specifier + '/index.ts']) {
        const url = new URL(candidate, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(HOOK), import.meta.url, {
  data: {
    stubs: [
      ['/services/audit-log', AUDIT_STUB],
      ['/middleware/auth', AUTH_STUB],
    ],
  },
});

const { createApprovalRouter } = await import('../../server/modules/approvals/approval-routes.ts');

const TENANT = '11111111-1111-4111-8111-111111111111';
const ATTACKER = '22222222-2222-4222-8222-222222222222';
const APPROVAL_ID = 'abc-123';

// Writes made through the decision runner, so the test can see which company each one was scoped to.
const decisionWrites = { scopes: [], approval: [], message: [] };
function resetDecisionWrites() {
  decisionWrites.scopes.length = 0;
  decisionWrites.approval.length = 0;
  decisionWrites.message.length = 0;
}

// Injected decision runner: a transaction handle whose two writes always apply.
const decisionDeps = {
  transactionsFor: (companyId) => {
    decisionWrites.scopes.push(companyId);
    return {
      runInTransaction: async (callback) => callback({
        writeApprovalDecision: async (write) => { decisionWrites.approval.push(write); return true; },
        writeMessageStatus: async (write) => { decisionWrites.message.push(write); return true; },
      }),
    };
  },
};

function makeService(calls) {
  const record = (name) => async (companyId, ...rest) => {
    calls.push({ name, companyId, rest });
    return { id: APPROVAL_ID, status: 'approved' };
  };
  return {
    listApprovals: async (companyId, opts) => { calls.push({ name: 'listApprovals', companyId, rest: [opts] }); return []; },
    // A send approval is linked to its message through params; a decision needs that link.
    getApproval: async (companyId, id) => {
      calls.push({ name: 'getApproval', companyId, rest: [id] });
      return { id: APPROVAL_ID, status: 'pending', params: { messageId: 'msg-1' } };
    },
    decideApproval: record('decideApproval'),
    revokeApproval: async (companyId, ...rest) => { calls.push({ name: 'revokeApproval', companyId, rest }); return { kind: 'ok', approval: { id: APPROVAL_ID } }; },
    resubmitApproval: async (companyId, ...rest) => { calls.push({ name: 'resubmitApproval', companyId, rest }); return { kind: 'ok', approval: { id: 'new' } }; },
    markExecuted: record('markExecuted'),
    listRules: async (companyId) => { calls.push({ name: 'listRules', companyId, rest: [] }); return []; },
  };
}

describe('approval routes company scope', () => {
  let server;
  let base;
  let calls;
  // Set per test: the company the verified session put on res.locals (null = none).
  let verifiedCompany;

  before(async () => {
    calls = [];
    const app = express();
    app.use(express.json());
    // Stands in for requireCompanyScope: sets res.locals.companyId from the verified session only.
    app.use('/api/approvals', (req, res, next) => {
      res.locals = res.locals ?? {};
      if (verifiedCompany) res.locals.companyId = verifiedCompany;
      // A req.user company that differs from the verified one must still be ignored.
      req.user = { id: 'u1', role: 'admin', companyId: ATTACKER };
      req.userId = 'u1';
      next();
    });
    app.use('/api/approvals', createApprovalRouter(makeService(calls), decisionDeps));
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}/api/approvals`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('list uses the verified company and ignores a query-supplied company', async () => {
    verifiedCompany = TENANT;
    calls.length = 0;
    const res = await fetch(`${base}/?companyId=${ATTACKER}&company_id=${ATTACKER}`, { headers: { 'x-company-id': ATTACKER } });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].companyId, TENANT);
  });

  test('decision ignores body companyId and uses the verified company', async () => {
    verifiedCompany = TENANT;
    calls.length = 0;
    resetDecisionWrites();
    const res = await fetch(`${base}/${APPROVAL_ID}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: ATTACKER, company_id: ATTACKER, reason: 'ok' }),
    });
    assert.equal(res.status, 200);
    // The decision runs through the injected runner, scoped to the verified company only.
    assert.deepEqual(decisionWrites.scopes, [TENANT]);
    assert.equal(decisionWrites.approval.length, 1);
    assert.equal(decisionWrites.approval[0].companyId, TENANT);
    assert.equal(decisionWrites.message.length, 1);
    assert.equal(decisionWrites.message[0].companyId, TENANT);
    assert.equal(JSON.stringify(decisionWrites).includes(ATTACKER), false);
  });

  test('decision is refused with 503 when no decision runner is injected', async () => {
    verifiedCompany = TENANT;
    const bare = express();
    bare.use(express.json());
    bare.use('/api/approvals', (req, res, next) => {
      res.locals = { companyId: TENANT };
      req.userId = 'u1';
      next();
    });
    bare.use('/api/approvals', createApprovalRouter(makeService([])));
    const srv = await new Promise((resolve) => { const s = bare.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/approvals/${APPROVAL_ID}/approve`, { method: 'POST' });
      assert.equal(res.status, 503);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  test('revoke, resubmit and executed all scope to the verified company', async () => {
    verifiedCompany = TENANT;
    calls.length = 0;
    await fetch(`${base}/${APPROVAL_ID}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: ATTACKER }),
    });
    await fetch(`${base}/${APPROVAL_ID}/resubmit`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: { amount: 1 } }),
    });
    await fetch(`${base}/${APPROVAL_ID}/executed`, { method: 'POST' });
    const scoped = calls.filter((c) => ['revokeApproval', 'resubmitApproval', 'markExecuted'].includes(c.name));
    assert.equal(scoped.length, 3);
    for (const c of scoped) assert.equal(c.companyId, TENANT, c.name);
  });

  test('resubmit still refuses a companyId field in the body', async () => {
    verifiedCompany = TENANT;
    calls.length = 0;
    const res = await fetch(`${base}/${APPROVAL_ID}/resubmit`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: {}, companyId: ATTACKER }),
    });
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  });

  test('fails closed with 403 when no verified company is on res.locals', async () => {
    verifiedCompany = null;
    calls.length = 0;
    const res = await fetch(`${base}/`, { headers: { 'x-company-id': ATTACKER } });
    assert.equal(res.status, 403);
    assert.equal(calls.length, 0);
  });
});


test('autonomy progress and verification routes enforce trusted session scope and explicit service availability',async()=>{
 const calls=[];
 const app=express();app.use(express.json());
 app.use('/api/approvals',(req,res,next)=>{
  res.locals.companyId=req.headers['x-test-no-tenant']==='1'?undefined:TENANT;
  req.userId=req.headers['x-test-anonymous']==='1'?undefined:'u1';
  next();
 });
 app.use('/api/approvals',createApprovalRouter(makeService([]),{
  autonomyDashboard:{async read(company,actor){calls.push(['read',company,actor]);return {kind:'ok',view:{companyId:company,state:'unavailable',rows:[],truncated:false,requiredOutputs:20,requiredDays:30,authorityGranted:false}};}},
  autonomyVerification:{async verify(company,actor,input){calls.push(['verify',company,actor,input]);return {kind:'conflict'};}}
 }));
 const srv=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+srv.address().port+'/api/approvals';
 try{
  const progress=await fetch(base+'/autonomy-progress?companyId='+ATTACKER);
  assert.equal(progress.status,200);assert.equal(progress.headers.get('cache-control'),'no-store');
  assert.equal((await progress.json()).companyId,TENANT);
  assert.deepEqual(calls[0],['read',TENANT,'u1']);
  assert.equal((await fetch(base+'/autonomy-progress',{headers:{'x-test-anonymous':'1'}})).status,401);
  assert.equal((await fetch(base+'/autonomy-progress',{headers:{'x-test-no-tenant':'1'}})).status,403);
  const verify=await fetch(base+'/autonomy-verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({companyId:ATTACKER,actorId:'other'})});
  assert.equal(verify.status,409);
  assert.deepEqual(calls[1],['verify',TENANT,'u1',{companyId:ATTACKER,actorId:'other'}]);
  assert.equal(calls.length,2);
 }finally{await new Promise(resolve=>srv.close(resolve));}
 const bare=express();bare.use((req,res,next)=>{res.locals.companyId=TENANT;req.userId='u1';next();});
 bare.use('/api/approvals',createApprovalRouter(makeService([])));
 const disabled=await new Promise(resolve=>{const s=bare.listen(0,'127.0.0.1',()=>resolve(s));});
 try{
  const res=await fetch('http://127.0.0.1:'+disabled.address().port+'/api/approvals/autonomy-verify',{method:'POST'});
  assert.equal(res.status,503);
 }finally{await new Promise(resolve=>disabled.close(resolve));}
});

// #931/#489: owner grant and revoke take the company and actor from the session, never from the body.
test('autonomy grant and revoke routes use the session company and actor, and refuse bad input',async()=>{
 const calls=[];
 const app=express();app.use(express.json());
 app.use('/api/approvals',(req,res,next)=>{res.locals.companyId=TENANT;req.userId=req.headers['x-test-anonymous']==='1'?undefined:'owner-1';next();});
 app.use('/api/approvals',createApprovalRouter(makeService([]),{autonomyGrants:{
  async grant(scope,owner,body){calls.push(['grant',scope,owner,body.companyId]);return body.maxActions===99?{ok:false,reason:'invalid'}:body.maxActions===7?{ok:false,reason:'not_grantable'}:{ok:true,grant:{grantId:'g1',maxActions:body.maxActions,expiresAt:'2027-01-22T00:00:00.000Z'}};},
  async revoke(scope,owner,grantId){calls.push(['revoke',scope,owner,grantId]);return grantId==='g1';},
 }}));
 const srv=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+srv.address().port+'/api/approvals';
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const scope={domain:'sales',action:'customer_messages.send',risk:'critical',policyRevision:'team-email.v1'};
 try{
  const ok=await post('/autonomy-grant',{...scope,companyId:ATTACKER,maxActions:50});
  assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'no-store');
  assert.equal((await ok.json()).grant.grantId,'g1');
  assert.deepEqual(calls[0],['grant',{companyId:TENANT,...scope},'owner-1',ATTACKER]);
  assert.equal((await post('/autonomy-grant',{...scope,maxActions:99})).status,400);
  assert.equal((await post('/autonomy-grant',{...scope,maxActions:7})).status,409);
  assert.equal((await post('/autonomy-grant',{...scope,domain:'bad domain'})).status,400);
  assert.equal((await post('/autonomy-grant',scope,{'x-test-anonymous':'1'})).status,401);
  assert.equal((await post('/autonomy-revoke',{...scope,grantId:'g1'})).status,200);
  assert.equal((await post('/autonomy-revoke',{...scope,grantId:'g2'})).status,409);
  assert.equal((await post('/autonomy-revoke',{...scope})).status,400);
  assert.deepEqual(calls.at(-1),['revoke',{companyId:TENANT,...scope},'owner-1','g2']);
 }finally{await new Promise(resolve=>srv.close(resolve));}
 const bare=express();bare.use(express.json());bare.use((req,res,next)=>{res.locals.companyId=TENANT;req.userId='u1';next();});
 bare.use('/api/approvals',createApprovalRouter(makeService([])));
 const disabled=await new Promise(resolve=>{const s=bare.listen(0,'127.0.0.1',()=>resolve(s));});
 try{
  const res=await fetch('http://127.0.0.1:'+disabled.address().port+'/api/approvals/autonomy-grant',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(scope)});
  assert.equal(res.status,503);
 }finally{await new Promise(resolve=>disabled.close(resolve));}
});
