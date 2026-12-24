/**
 * #1344: GET /api/workforce/agents/:agentId, the agent detail screen's read.
 * The real roster router and loadAgentDetail, a real roster from the real role catalogue, real operator controls and
 * synthetic run records. Stub authenticate and role guard, real requireCompanyScope, real express on an ephemeral port.
 * Run: node --test --experimental-transform-types tests/routes/workforce-agent-detail.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';

try {
  await import('zod');
} catch {
  const entry = process.env.ZOD_FALLBACK_ENTRY ?? '/opt/npm-tools/node_modules/zod/index.js';
  register('./zod-fallback.hooks.mjs', import.meta.url, { data: { entry } });
}

const { createWorkforceRosterRouter } = await import('../../server/routes/workforce-roster-routes.ts');
const { requireCompanyScope } = await import('../../server/middleware/company-scope.ts');
const { loadAgentDetail, agentOnRun, effectiveAgentState } = await import('../../server/workforce/runtime/agent-detail.ts');
const { createControlState, pauseAgent } = await import('../../server/workforce/runtime/controls.ts');
const loader = await import('../../server/workforce/catalogue/loader.ts');
const roster = await import('../../server/workforce/roster.ts');

const catalogue = await loader.loadRoleCatalogue(fileURLToPath(new URL('../../server/workforce/catalogue/roles/', import.meta.url)));
const CO_A = '11111111-1111-4111-8111-111111111111';
const CO_B = '22222222-2222-4222-8222-222222222222';
const ADMIN_A = { userId: 'u-a', role: 'admin', companyId: CO_A };
const MEMBER_A = { userId: 'u-mem', role: 'member', companyId: CO_A };
const ADMIN_B = { userId: 'u-b', role: 'admin', companyId: CO_B };
const NOW = new Date('2026-12-23T12:00:00.000Z');

const guards = {
  authenticate: (req, res, next) => {
    const raw = req.headers['x-test-user'];
    if (!raw) return res.status(401).json({ error: 'Authentication required' });
    const u = JSON.parse(raw);
    req.userId = u.userId;
    req.user = { id: u.userId, role: u.role, companyId: u.companyId };
    next();
  },
  requireCompanyScope: requireCompanyScope(),
  requireApprover: (req, res, next) => (req.user && ['admin', 'manager'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Insufficient permissions' })),
};

function buildRoster() {
  const r = roster.createRoster(catalogue);
  for (const [companyId, agentId] of [[CO_A, 'agent-a-1'], [CO_A, 'agent-a-2'], [CO_B, 'agent-b-1']]) {
    const result = roster.createAgent(r, { companyId, roleId: 'appointment-reminder', agentId, channels: ['sms'], autonomy: 'assist' });
    assert.equal(result.ok, true, result.message);
  }
  return r;
}

function run(id, companyId, status, updatedAt, extra = {}) {
  return { id, companyId, status, version: 1, createdAt: updatedAt, updatedAt, team: { coordinator: 'agent-a-2', members: [] }, path: ['agent-a-2'],
    delegations: [], limits: {}, budget: {}, retry: {}, pendingApproval: null, reason: null, ...extra };
}

const RUNS = [
  run('r-open', CO_A, 'running', '2026-12-23T11:00:00.000Z', { path: ['agent-a-2', 'agent-a-1'] }),
  run('r-done', CO_A, 'completed', '2026-12-23T10:00:00.000Z', { team: { coordinator: 'agent-a-2', members: ['agent-a-1'] } }),
  run('r-failed', CO_A, 'failed', '2026-12-23T09:00:00.000Z', { path: ['agent-a-1'], reason: 'tool_error' }),
  run('r-other', CO_A, 'completed', '2026-12-23T08:00:00.000Z'),
  // Another company's run naming the same agent id is never read for company A.
  run('r-b', CO_B, 'failed', '2026-12-23T08:30:00.000Z', { path: ['agent-a-1'] }),
];

function deps(r, controls = createControlState(), calls = []) {
  return {
    getAgent: async (companyId, agentId) => { calls.push(['getAgent', companyId, agentId]); return roster.getAgent(r, companyId, agentId); },
    listRuns: async (companyId) => { calls.push(['listRuns', companyId]); return RUNS.filter((x) => x.companyId === companyId); },
    roleName: (roleId) => loader.getRole(catalogue, roleId)?.name ?? null,
    controlState: () => controls,
    now: () => NOW,
  };
}

async function start(routerDeps) {
  const app = express();
  app.use(createWorkforceRosterRouter(routerDeps, guards));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
    get: (path, user) => fetch(base + path, { headers: user ? { 'x-test-user': JSON.stringify(user) } : {} })
      .then(async (res) => ({ status: res.status, body: await res.json().catch(() => null), cache: res.headers.get('cache-control') })),
  };
}

test('an agent is on a run as coordinator, member, path entry or waiting approver', () => {
  const base = run('x', CO_A, 'running', NOW.toISOString(), { team: { coordinator: 'c', members: ['m'] }, path: ['c', 'p'] });
  for (const id of ['c', 'm', 'p']) assert.equal(agentOnRun(base, id), true, id);
  assert.equal(agentOnRun({ ...base, pendingApproval: { actorKind: 'agent', actorKey: 'w' } }, 'w'), true);
  assert.equal(agentOnRun({ ...base, pendingApproval: { actorKind: 'human', actorKey: 'w' } }, 'w'), false);
  assert.equal(agentOnRun(base, 'nobody'), false);
});

test('state follows the roster list: a control restricts an active agent and never revives an inactive one', () => {
  const agent = { status: 'active' };
  assert.equal(effectiveAgentState(agent, undefined), 'active');
  assert.equal(effectiveAgentState(agent, { status: 'paused' }), 'paused');
  assert.equal(effectiveAgentState(agent, { status: 'disabled' }), 'disabled');
  assert.equal(effectiveAgentState({ status: 'retired' }, { status: 'active' }), 'retired');
});

test('the detail lists only this agent and company work, newest first, with the catalogue role name', async () => {
  const r = buildRoster();
  const view = await loadAgentDetail(deps(r), CO_A, 'agent-a-1');
  assert.equal(view.agentId, 'agent-a-1');
  assert.equal(view.roleName, loader.getRole(catalogue, 'appointment-reminder').name);
  assert.equal(view.state, 'active');
  assert.deepEqual(view.assignedWork.map((w) => w.runId), ['r-open']);
  assert.deepEqual(view.recentResults.map((w) => w.runId), ['r-done', 'r-failed']);
  assert.deepEqual(view.errors.map((w) => [w.runId, w.reason]), [['r-failed', 'tool_error']]);
});

test('an operator pause shows on the detail as it does on the roster', async () => {
  const r = buildRoster();
  const controls = pauseAgent(createControlState(), CO_A, 'agent-a-1', { kind: 'human', userId: 'u-a' }).state;
  assert.equal((await loadAgentDetail(deps(r, controls), CO_A, 'agent-a-1')).state, 'paused');
});

test('the route serves the caller company agent detail, uncached', async () => {
  const r = buildRoster();
  const srv = await start({ getAgentDetail: (companyId, agentId) => loadAgentDetail(deps(r), companyId, agentId) });
  try {
    const res = await srv.get('/api/workforce/agents/agent-a-1', ADMIN_A);
    assert.equal(res.status, 200);
    assert.equal(res.cache, 'no-store');
    assert.equal(res.body.agentId, 'agent-a-1');
    assert.deepEqual(Object.keys(res.body).sort(), ['agentId', 'assignedWork', 'autonomy', 'channels', 'errors', 'permissions', 'recentResults', 'roleId', 'roleName', 'state']);
  } finally { await srv.close(); }
});

test('another company agent, an unknown id and a malformed id read as not found', async () => {
  const r = buildRoster();
  const calls = [];
  const srv = await start({ getAgentDetail: (companyId, agentId) => loadAgentDetail(deps(r, createControlState(), calls), companyId, agentId) });
  try {
    assert.equal((await srv.get('/api/workforce/agents/agent-b-1', ADMIN_A)).status, 404);
    assert.equal((await srv.get('/api/workforce/agents/agent-a-1', ADMIN_B)).status, 404);
    assert.equal((await srv.get('/api/workforce/agents/nobody', ADMIN_A)).status, 404);
    const before = calls.length;
    assert.equal((await srv.get('/api/workforce/agents/a%2Fb', ADMIN_A)).status, 404);
    assert.equal((await srv.get(`/api/workforce/agents/${'x'.repeat(129)}`, ADMIN_A)).status, 404);
    assert.equal(calls.length, before, 'a malformed id is refused before any read');
  } finally { await srv.close(); }
});

test('unauthenticated, plain members and an unwired detail are refused before any read', async () => {
  let reads = 0;
  const srv = await start({ getAgentDetail: async () => { reads += 1; return null; } });
  try {
    assert.equal((await srv.get('/api/workforce/agents/agent-a-1', null)).status, 401);
    assert.equal((await srv.get('/api/workforce/agents/agent-a-1', MEMBER_A)).status, 403);
    assert.equal(reads, 0);
  } finally { await srv.close(); }
  const unwired = await start({});
  try {
    const res = await unwired.get('/api/workforce/agents/agent-a-1', ADMIN_A);
    assert.equal(res.status, 503);
    assert.equal(res.body.dependency, 'getAgentDetail');
  } finally { await unwired.close(); }
});
