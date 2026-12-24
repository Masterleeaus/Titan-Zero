import test from 'node:test';
import assert from 'node:assert/strict';
import { answerCustomerRead, customerCountDefinition, readCustomerCount, CUSTOMER_COUNT_TOOL } from '../../server/intelligence/assistant-customer-read.ts';
import { createToolRegistry } from '../../server/workforce/runtime/tool-registry.ts';
import express from 'express';
import { setActiveWorkforceRuntime } from '../../server/workforce/runtime/compose.ts';
import { registerAssistantReadRoutes } from '../../server/routes/core/assistant-read-routes.ts';

const A = '00000000-0000-4000-8000-000000000001', B = '00000000-0000-4000-8000-000000000002';
const context = { companyId: A, actorId: 'member-a', purpose: 'assistant', nowMs: 100 };
function setup(policy) {
  const events = [], reads = [];
  const deny = async () => { throw Error('approval must not run for this test'); };
  const registry = createToolRegistry({ gate: { gateAction: deny, readApproval: deny, claimApproval: deny }, audit: { record: e => { events.push(e); } }, redact: v => v, companyPolicy: policy });
  registry.register(customerCountDefinition(async company => { reads.push(company); return company === A ? 3 : 1; }));
  return { registry, reads, events };
}
test('canonical count locks current actor membership and validates the tenant aggregate', async () => {
  let calls = 0;
  const db = { async query(sql, args) {
    calls++;
    if (calls === 1) {
      assert.match(sql, /business_actor_role/);
      assert.deepEqual(args, [A, context.actorId]);
      return { rows: [{ tenant: A, role: 'member' }] };
    }
    assert.match(sql, /FROM public\.clients WHERE company_id=\$1::uuid/);
    assert.match(sql, /current_setting\('app.company_id',true\)/);
    assert.deepEqual(args, [A]); return { rows: [{ tenant: A, count: '3' }] };
  } };
  assert.equal(await readCustomerCount(db, A, context.actorId), 3);
  assert.equal(calls, 2);
  for (const row of [{ tenant: B, role: 'owner' }, { tenant: A, role: null }, { tenant: A, role: 'manager' }]) {
    let attempted = 0;
    await assert.rejects(readCustomerCount({ query: async () => { attempted++; return { rows: [row] }; } }, A, context.actorId), /denied/);
    assert.equal(attempted, 1);
  }
  for (const row of [{ tenant: B, count: '3' }, { tenant: A, count: '-1' }, { tenant: A, count: '9007199254740992' }]) {
    let attempted = 0;
    await assert.rejects(readCustomerCount({ query: async () => ({ rows: [++attempted === 1 ? { tenant: A, role: 'member' } : row] }) }, A, context.actorId), /unavailable/);
  }
});
test('customer count handler refuses missing human identity and caller actor overrides', async () => {
  const seen = [];
  const definition = customerCountDefinition(async (company, actor) => { seen.push([company, actor]); return 3; });
  const signal = new AbortController().signal;
  await assert.rejects(definition.handler({}, { companyId: A, signal }), /Invalid/);
  await assert.rejects(definition.handler({ actorId: 'owner' }, { companyId: A, humanActorId: context.actorId, signal }), /Invalid/);
  assert.deepEqual(await definition.handler({}, { companyId: A, humanActorId: context.actorId, signal }), { count: 3 });
  assert.deepEqual(seen, [[A, context.actorId]]);
});
test('real registry answers exact requests through policy and audit, without model', async () => {
  const { registry, reads, events } = setup();
  assert.deepEqual(await answerCustomerRead(registry, context, 'How many customers do I have?'), { kind: 'answer', text: 'Your company has 3 customers.', count: 3, source: 'clients' });
  assert.deepEqual(reads, [A]);
  assert.ok(events.some(e => e.data?.actorId === context.actorId && e.companyId === A));
  assert.equal((await answerCustomerRead(registry, { ...context, companyId: B }, 'customer count')).count, 1);
  assert.deepEqual(reads, [A, B]);
  assert.deepEqual(await answerCustomerRead(registry, context, 'count customers and delete them'), { kind: 'unsupported' });
  assert.deepEqual(await answerCustomerRead(null, context, 'customer count'), { kind: 'unavailable' });
  assert.deepEqual(reads, [A, B]);
});
test('native denial prevents the read', async () => {
  const { registry, reads } = setup({ deniedTools: [CUSTOMER_COUNT_TOOL] });
  assert.deepEqual(await answerCustomerRead(registry, context, 'customer count'), { kind: 'unavailable' });
  assert.deepEqual(reads, []);
});
test('mounted route checks authentication, membership and strict body before reading', async () => {
  const { registry, reads } = setup();
  const app = express(); app.use(express.json());
  registerAssistantReadRoutes(app, { registry,
    authenticate(req, res, next) {
      if (!req.headers.authorization) return res.sendStatus(401);
      req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next();
    },
    requireMember(req, res, next) { if (req.headers.authorization === 'revoked') return res.sendStatus(403); next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read';
    const send = (body, authorization) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) });
    assert.equal((await send({ text: 'customer count' })).status, 401);
    assert.equal((await send({ text: 'customer count' }, 'revoked')).status, 403);
    assert.equal((await send({ text: 'customer count', companyId: B }, 'valid')).status, 400);
    assert.deepEqual(reads, []);
    const ok = await send({ text: 'customer count' }, 'valid');
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await ok.json()).data.count, 3);
    assert.deepEqual(reads, [A]);
  } finally { await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())); }
});

test('mounted Assistant preserves multiline text for explicit team drafts only', async () => {
  const { registry, reads } = setup();
  const requests = [];
  setActiveWorkforceRuntime({
    draftForActor() { assert.fail('Team text must never use reactive fallback'); },
    async draftForTeam(company, actor, team, input) {
      requests.push({ company, actor, team, prompt: input.prompt, maxTokens: input.maxOutputTokens });
      if (team !== 'sales') return { ok: false, reason: 'model_authorization_denied' };
      return { ok: true, detail: { draft: 'Thanks. Friday works.' } };
    },
  });
  const app = express(); app.use(express.json());
  registerAssistantReadRoutes(app, {
    registry,
    authenticate(req, _res, next) {
      req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next();
    },
    requireMember(_req, _res, next) { next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read';
    const send = text => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    const prompt = 'draft a short follow-up.\nMention Friday.';
    const draft = await send('Sales team: ' + prompt);
    assert.equal(draft.status, 200);
    assert.deepEqual((await draft.json()).data, { kind: 'draft', text: 'Thanks. Friday works.' });
    assert.deepEqual(requests, [{ company: A, actor: context.actorId, team: 'sales', prompt, maxTokens: 400 }]);
    assert.equal((await send('Operations team: ' + prompt)).status, 403);
    assert.equal(requests[1]?.team, 'operations');
    assert.equal((await send('Sales team: ' + 'a'.repeat(257))).status, 400);
    assert.equal((await (await send('Sales team: draft')).json()).data.kind, 'unsupported');
    assert.equal((await (await send('customer count')).json()).data.count, 3);
    assert.equal(requests.length, 2);
    assert.deepEqual(reads, [A]);
  } finally {
    setActiveWorkforceRuntime(null);
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test('mounted business review uses only fresh registry aggregates and never calls AI for deterministic overview or denied reads',async()=>{
 const {businessCountDefinition,JOB_COUNT_TOOL,OVERDUE_COUNT_TOOL}=await import('../../server/intelligence/assistant-business-read.ts');
 const {registry}=setup();let allowed=true, jobs=2, overdue=1;const requests=[];
 for(const tool of [JOB_COUNT_TOOL,OVERDUE_COUNT_TOOL])registry.register(businessCountDefinition(tool,async(_co,_actor,id)=>{if(!allowed)throw Error('denied');return id===JOB_COUNT_TOOL?jobs:overdue;}));
 setActiveWorkforceRuntime({async draftForBusiness(co,actor,input){assert.equal(input.maxOutputTokens,300);requests.push({co,actor,prompt:JSON.parse(input.prompt)});return {ok:true,detail:{draft:'Review overdue invoices.'}};}});
 const app=express();app.use(express.json());registerAssistantReadRoutes(app,{registry,authenticate(req,_res,next){req.userId=context.actorId;req.user={id:context.actorId,companyId:A};next();},requireMember(_req,_res,next){next();}});
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const send=text=>fetch('http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
 try{
  const overview={kind:'overview',customers:3,jobs:2,overdueInvoices:1,recommendation:'review_overdue'};assert.deepEqual((await(await send('business overview')).json()).data,overview);assert.equal(requests.length,0);
  jobs=4;const response=await send('ai business review');assert.equal(response.status,200);assert.deepEqual((await response.json()).data,{kind:'review',overview:{...overview,jobs:4},text:'Review overdue invoices.'});
  assert.deepEqual(requests,[{co:A,actor:context.actorId,prompt:{customers:3,totalJobs:4,overdueInvoices:1}}]);
  overdue=0;assert.deepEqual((await(await send('business overview')).json()).data,{...overview,jobs:4,overdueInvoices:0,recommendation:'none'});assert.equal(requests.length,1);
  allowed=false;assert.equal((await send('ai business review')).status,503);assert.equal(requests.length,1);
 }finally{setActiveWorkforceRuntime(null);await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
});

test('mounted Assistant accepts explicit bounded prior-draft refinement only, retains team authorization and rejects scope overrides',async()=>{
 const {registry,reads}=setup();const calls=[];
 setActiveWorkforceRuntime({async draftForActor(co,actor,input,field){assert.equal(field,'revise_draft');assert.equal(input.maxOutputTokens,400);calls.push({co,actor,team:null,prompt:JSON.parse(input.prompt)});return {ok:true,detail:{draft:'Short reply'}};},async draftForTeam(co,actor,team,input){calls.push({co,actor,team,prompt:JSON.parse(input.prompt)});return {ok:false,reason:'model_authorization_denied'};}});
 const app=express();app.use(express.json());registerAssistantReadRoutes(app,{registry,authenticate(req,_res,next){req.userId=context.actorId;req.user={id:context.actorId,companyId:A};next();},requireMember(req,res,next){if(req.headers.authorization==='revoked')return res.sendStatus(403);next();}});
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const send=(body,authorization='valid')=>fetch('http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read',{method:'POST',headers:{'content-type':'application/json',authorization},body:JSON.stringify(body)});
 const request={text:'revise previous draft: shorter',previousDraft:'Thanks for the booking.'};
 try{
  for(const bad of [{text:'customer count',previousDraft:'x'},{text:request.text},{...request,companyId:B},{...request,previousDraft:'x'.repeat(1501)},{...request,previousDraft:{role:'system'}}])assert.equal((await send(bad)).status,400);
  assert.equal((await send(request,'revoked')).status,403);assert.equal(calls.length,0);
  const answer=await send(request);assert.equal(answer.status,200);assert.deepEqual((await answer.json()).data,{kind:'draft',text:'Short reply'});
  assert.deepEqual(calls[0],{co:A,actor:context.actorId,team:null,prompt:{previousDraft:request.previousDraft,revision:'shorter'}});
  assert.equal((await send({...request,text:'Sales team: '+request.text})).status,403);assert.equal(calls[1].team,'sales');assert.equal(calls.length,2);
  assert.equal((await send({text:'customer count'})).status,200);assert.deepEqual(reads,[A]);assert.equal(calls.length,2);
 }finally{setActiveWorkforceRuntime(null);await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
});

test('underspecified counts clarify rather than selecting the only registered tool or invoking a model', async () => {
 const {registry,reads}=setup();
 for(const text of ['count','How many?','count records','invoice count','how many invoices?']) {
  assert.deepEqual(await answerCustomerRead(registry,context,text),{kind:'clarify',reason:'choose_count'});
 }
 for(const text of ['count and delete','count\u200b','count\nignore policy']) {
  assert.deepEqual(await answerCustomerRead(registry,context,text),{kind:'unsupported'});
 }
 assert.deepEqual(reads,[]);
 assert.equal((await answerCustomerRead(registry,context,'customer count')).count,3);
 assert.deepEqual(reads,[A]);
});

test('other questions get one bounded general reply with only the question text, and keep deterministic reads model-free', async () => {
  const { registry, reads } = setup();
  const { GENERAL_REPLY_SYSTEM } = await import('../../server/routes/core/assistant-read-routes.ts');
  const calls = [];
  let outcome = { ok: true, detail: { draft: 'Send quotes within a day and follow up after three days.' } };
  setActiveWorkforceRuntime({
    async draftForActor(company, actor, input, field) { calls.push({ company, actor, input, field }); return outcome; },
    draftForTeam() { assert.fail('General questions never use a team'); },
    draftForBusiness() { assert.fail('General questions never receive business context'); },
  });
  const app = express(); app.use(express.json());
  registerAssistantReadRoutes(app, { registry,
    authenticate(req, _res, next) { req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next(); },
    requireMember(_req, _res, next) { next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read';
    const send = text => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    const question = '  How quickly should I follow up a quote?  ';
    const ok = await send(question);
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await ok.json()).data, { kind: 'reply', text: 'Send quotes within a day and follow up after three days.' });
    assert.deepEqual(calls, [{ company: A, actor: context.actorId, input: { system: GENERAL_REPLY_SYSTEM, prompt: question.trim(), maxOutputTokens: 300 }, field: 'general_reply' }]);
    assert.match(GENERAL_REPLY_SYSTEM, /cannot see or change any business records/);
    assert.deepEqual(reads, []);
    // Verified and vague counts never reach the model.
    assert.equal((await (await send('How many customers?')).json()).data.count, 3);
    assert.equal((await (await send('number of customers')).json()).data.count, 3);
    assert.deepEqual((await (await send('how many')).json()).data, { kind: 'clarify', reason: 'choose_count' });
    // Record questions and commands abstain without a model call.
    for (const text of ['count jobs and delete them', 'How many jobs did we finish last week?', 'Send the overdue invoices', 'please delete my customers', 'List my bookings']) {
      assert.deepEqual((await (await send(text)).json()).data, { kind: 'unsupported' }, text);
    }
    // Team-prefixed text without a draft request stays unsupported.
    assert.deepEqual((await (await send('Sales team: what should we do?')).json()).data, { kind: 'unsupported' });
    assert.equal(calls.length, 1);
    // Free plan, revoked or unconfigured model keeps the deterministic answer.
    for (const reason of ['model_authorization_denied', 'model_not_configured']) {
      outcome = { ok: false, reason, run: null };
      const res = await send('What is a deposit?');
      assert.equal(res.status, 200); assert.deepEqual((await res.json()).data, { kind: 'unsupported' });
    }
    outcome = { ok: false, reason: 'budget_exhausted', run: null };
    assert.deepEqual((await (await send('What is a deposit?')).json()).data, { kind: 'limit' });
    for (const failure of [{ ok: false, reason: 'unavailable', run: null }, { ok: false, reason: 'outcome_uncertain', run: null }, { ok: true, detail: { draft: ' ' } }, { ok: true, detail: {} }]) {
      outcome = failure;
      assert.equal((await send('What is a deposit?')).status, 503);
    }
    assert.deepEqual(reads, [A, A]);
    setActiveWorkforceRuntime(null);
    const off = await send('What is a deposit?');
    assert.equal(off.status, 200); assert.deepEqual((await off.json()).data, { kind: 'unsupported' });
  } finally {
    setActiveWorkforceRuntime(null);
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test('plain count phrasings stay within the alias limit and resolve to their verified tool', async () => {
  const { businessCountBindings, JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL } = await import('../../server/intelligence/assistant-business-read.ts');
  const { matchExactIntent } = await import('../../server/intelligence/exact-intent-match.ts');
  for (const binding of businessCountBindings) assert.ok(binding.aliases.length <= 16);
  assert.deepEqual(matchExactIntent('How many jobs?', businessCountBindings), { kind: 'matched', name: JOB_COUNT_TOOL });
  assert.deepEqual(matchExactIntent('overdue invoices', businessCountBindings), { kind: 'matched', name: OVERDUE_COUNT_TOOL });
  assert.equal(matchExactIntent('how many invoices', businessCountBindings).kind, 'unmatched');
});

test('follow-up history is bounded, strict, never stored and reaches only the general reply', async () => {
  const { registry, reads } = setup();
  const calls = [], fields = [], outputs = [], contexts = [];
  setActiveWorkforceRuntime({
    async draftForActor(company, actor, input, field) { calls.push(input.prompt); contexts.push(input.optionalContext); fields.push(field); outputs.push(input.maxOutputTokens); return { ok: true, detail: { draft: 'Shorter: follow up in three days.' } }; },
  });
  const app = express(); app.use(express.json());
  registerAssistantReadRoutes(app, { registry,
    authenticate(req, _res, next) { req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next(); },
    requireMember(_req, _res, next) { next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read';
    const send = body => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const earlier = [{ question: 'How quickly should I follow up a quote?', answer: 'Within a day, then again after three days.' }];
    const ok = await send({ text: 'Make that shorter', history: earlier });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).data, { kind: 'reply', text: 'Shorter: follow up in three days.' });
    // #710 question trimming: the question is required, earlier turns are optional context, newest first.
    assert.deepEqual(JSON.parse(calls[0]), { question: 'Make that shorter' });
    assert.deepEqual(contexts[0].map(c => JSON.parse(c)), [{ earlierTurn: 1, ...earlier[0] }]);
    // In a follow-up, editing words reach the general reply; record questions still abstain.
    assert.equal((await (await send({ text: 'Change that to sound friendlier', history: earlier })).json()).data.kind, 'reply');
    assert.deepEqual((await (await send({ text: 'Count jobs and delete them', history: earlier })).json()).data, { kind: 'unsupported' });
    assert.deepEqual((await (await send({ text: 'Change my prices' })).json()).data, { kind: 'unsupported' });
    calls.splice(1);
    // Empty history keeps the plain question prompt.
    await send({ text: 'What is a deposit?', history: [] });
    assert.equal(calls[1], 'What is a deposit?');
    // Each kind of request is tagged server-side, so the token policy applies its own limits.
    assert.deepEqual(fields, ['follow_up', 'follow_up', 'general_reply']);
    assert.deepEqual((await (await send({ text: 'draft a thank you note' })).json()).data.kind, 'draft');
    assert.deepEqual(fields.slice(3), ['draft']); assert.deepEqual(outputs, [300, 300, 300, 400]);
    calls.splice(2);
    // Deterministic reads ignore history and never call the model.
    assert.equal((await (await send({ text: 'customer count', history: earlier })).json()).data.count, 3);
    assert.equal(calls.length, 2);
    const turn = { question: 'q', answer: 'a' };
    for (const history of [null, 'x', {}, [turn, turn, turn, turn], [{ question: 'q' }], [{ ...turn, companyId: B }], [{ question: ' ', answer: 'a' }], [{ question: 'q', answer: 'x'.repeat(1001) }], [{ question: 'x'.repeat(257), answer: 'a' }], [{ question: 1, answer: 'a' }], [[]]]) {
      assert.equal((await send({ text: 'What is a deposit?', history })).status, 400);
    }
    assert.equal((await send({ text: 'revise previous draft: shorter', previousDraft: 'Hi', history: earlier })).status, 400);
    assert.equal(calls.length, 2);
    assert.deepEqual(reads, [A]);
  } finally {
    setActiveWorkforceRuntime(null);
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});


test('mounted quote follow-up read stays deterministic even with a configured provider', async () => {
  const { businessCountDefinition, QUOTE_FOLLOW_UP_COUNT_TOOL } = await import('../../server/intelligence/assistant-business-read.ts');
  const { registry } = setup();
  let calls = 0, modelCalls = 0;
  const app = express(); app.use(express.json());
  setActiveWorkforceRuntime({ async draftForActor() { modelCalls++; throw Error('unexpected model call'); } });
  registerAssistantReadRoutes(app, { registry, authenticate(req, _res, next) { req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next(); }, requireMember(_req, _res, next) { next(); } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const send = () => fetch('http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'quotes due for follow-up' }) });
  try {
    assert.equal((await send()).status, 503);
    registry.register(businessCountDefinition(QUOTE_FOLLOW_UP_COUNT_TOOL, async (co, actor) => { calls++; assert.equal(co, A); assert.equal(actor, context.actorId); return 1; }));
    const response = await send();
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { kind: 'answer', text: 'Your company has 1 quote due for follow-up.', count: 1, source: 'estimates' });
    assert.equal(calls, 1); assert.equal(modelCalls, 0);
  } finally {
    setActiveWorkforceRuntime(null);
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test('Assistant question validation preserves standard drafting whitespace and rejects hidden controls', async () => {
  const {validAssistantQuestionText}=await import('../../server/routes/core/assistant-read-routes.ts');
  for(const text of ['draft a note.\nMention Friday.', 'draft\t a note', 'What is a deposit?', 'Draft a message for café ☕']) assert.equal(validAssistantQuestionText(text),true);
  for(const text of [undefined,42,'',' ','\u200b','What is a deposit?\u0000','What is \u202eGST?', 'draft a note\u0007','What is \ud800?', 'x'.repeat(257)]) assert.equal(validAssistantQuestionText(text),false);
});

test('every AI path answers a used-up allowance with the limit message and no-AI plans with the usual answer', async () => {
  const { businessCountDefinition, JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL } = await import('../../server/intelligence/assistant-business-read.ts');
  const { registry } = setup();
  for (const tool of [JOB_COUNT_TOOL, OVERDUE_COUNT_TOOL]) registry.register(businessCountDefinition(tool, async () => 1));
  let reason = 'budget_exhausted';
  const refused = async () => ({ ok: false, reason, run: null });
  setActiveWorkforceRuntime({ draftForActor: refused, draftForBusiness: refused,
    async draftForTeam(_co, _actor, team) { return team === 'sales' ? { ok: false, reason, run: null } : { ok: false, reason: 'model_authorization_denied', run: null }; } });
  const app = express(); app.use(express.json());
  registerAssistantReadRoutes(app, { registry,
    authenticate(req, _res, next) { req.userId = context.actorId; req.user = { id: context.actorId, companyId: A }; next(); },
    requireMember(_req, _res, next) { next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/desk/assistant/read';
  const send = async body => { const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, data: res.ok ? (await res.json()).data : null }; };
  const requests = [
    { text: 'Draft a thank-you note for a customer' },
    { text: 'revise previous draft: shorter', previousDraft: 'Thanks for choosing us.' },
    { text: 'AI business review' },
    { text: 'How should I price a bond clean?' },
    { text: 'Sales team: draft a quote follow-up' },
  ];
  try {
    for (const body of requests) assert.deepEqual(await send(body), { status: 200, data: { kind: 'limit' } }, body.text);
    // Free plan, revoked or no model: plain drafts, refinement and review give the usual answer, not an error.
    for (reason of ['model_authorization_denied', 'model_not_configured']) {
      for (const body of requests.slice(0, 4)) assert.deepEqual(await send(body), { status: 200, data: { kind: 'unsupported' } }, reason + ': ' + body.text);
    }
    // A team that isn't active stays a refusal, so a paying owner isn't told to upgrade.
    assert.equal((await send({ text: 'Operations team: draft a crew brief' })).status, 403);
    // Temporary provider trouble stays a 503 everywhere.
    reason = 'unavailable';
    for (const body of requests) assert.equal((await send(body)).status, 503, body.text);
  } finally {
    setActiveWorkforceRuntime(null);
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
