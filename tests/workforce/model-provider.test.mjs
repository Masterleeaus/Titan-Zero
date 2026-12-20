import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIModelProvider} from '../../server/workforce/runtime/model-provider.ts';
import {ProviderCircuitBreaker} from '../../server/workforce/runtime/provider-circuit.ts';
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
const env={WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_API_KEY:'test-key',WORKFORCE_OPENAI_MODEL:'test-model',WORKFORCE_MODEL_TIMEOUT_MS:'100'};
const CALL='aaaaaaaa-0000-4000-8000-000000000001', NEXT='aaaaaaaa-0000-4000-8000-000000000002';
const input={companyId:A,runId:'run-1',callId:CALL,system:'secret',prompt:'hello',maxOutputTokens:20};
const usage={prompt_tokens:10,completion_tokens:4,total_tokens:14};
const response=(u=usage, choice={finish_reason:'stop',message:{content:'answer'}})=>Response.json({usage:u,choices:[choice]});
function setup({fetcher=async()=>response(),deny=false,redact,settleError=false}={}){
 const events=[];
 const deps={redact:async(co,text)=>{events.push(['redact',co]);return redact?redact(text):text.replace('secret','[redacted]');},budget:{async reserve(r){events.push(['reserve',r]);if(deny)return null;return {async settle(receipt){events.push(['settle',receipt]);if(settleError)throw Error('secret');}};}},fetch:async(url,opts)=>{events.push(['fetch',url,opts]);return fetcher(url,opts);},sleep:async(ms)=>{events.push(['sleep',ms]);}};
 return {events,deps,provider:createOpenAIModelProvider(env,deps)};
}
test('disabled or invalid config returns null and never sends',()=>{
 const {deps,events}=setup();
 for(const e of [{},{...env,WORKFORCE_OPENAI_API_KEY:''},{...env,WORKFORCE_MODEL_TIMEOUT_MS:'0'},{...env,WORKFORCE_OPENAI_MODEL:'https://bad'}])assert.equal(createOpenAIModelProvider(e,deps),null);
 assert.equal(createOpenAIModelProvider(env,{...deps,budget:null}),null);
 assert.deepEqual(events,[]);
});
test('redact, reserve, send to fixed host and settle actual usage in order',async()=>{
 const {provider,events}=setup();
 assert.deepEqual(await provider.complete(input),{ok:true,text:'answer',usage:{inputTokens:10,outputTokens:4,totalTokens:14}});
 assert.deepEqual(events.map(e=>e[0]),['redact','redact','reserve','fetch','settle']);
 assert.equal(events[2][1].companyId,A);assert.equal(events[2][1].callId,CALL);assert.equal(events[2][1].maxOutputTokens,20);
 const [,url,opts]=events[3];assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(opts.redirect,'error');
 const body=JSON.parse(opts.body);assert.equal(body.messages[0].content,'[redacted]');assert.equal(body.store,false);assert.equal(body.max_completion_tokens,20);assert.equal('companyId' in body,false);assert.equal('callId' in body,false);assert.equal('tools' in body,false);
 assert.deepEqual(events[4][1],{outcome:'success',usage:{inputTokens:10,outputTokens:4,totalTokens:14}});
 await provider.complete({...input,companyId:B});assert.equal(events[7][1].companyId,B);
});
test('invalid input, redaction failure and budget refusal never call provider',async()=>{
 let s=setup({deny:true});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'budget_exhausted'});assert.equal(s.events.some(e=>e[0]==='fetch'),false);
 s=setup({redact:()=>{throw Error('private');}});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'redaction_failed'});assert.equal(s.events.some(e=>e[0]==='reserve'),false);
 s=setup();assert.deepEqual(await s.provider.complete({...input,companyId:'bad'}),{ok:false,reason:'invalid_input'});assert.deepEqual(s.events,[]);
});
test('429 retries once with a fresh reservation; unknown usage never becomes zero',async()=>{
 let calls=0;const s=setup({fetcher:async()=>++calls===1?new Response('private',{status:429}):response()});
 assert.equal((await s.provider.complete(input)).ok,true);
 assert.deepEqual(s.events.filter(e=>e[0]==='reserve').map(e=>[e[1].callId,e[1].attempt]),[[CALL,1],[CALL,2]]);assert.deepEqual(s.events.filter(e=>e[0]==='settle')[0][1],{outcome:'rate_limited',usage:null});
 const twice=setup({fetcher:async()=>new Response('private',{status:429})});assert.deepEqual(await twice.provider.complete(input),{ok:false,reason:'rate_limited'});assert.equal(twice.events.filter(e=>e[0]==='fetch').length,2);
});
test('timeout and ambiguous network failures are not retried and settle unknown usage',async()=>{
 let signal;let s=setup({fetcher:async(_url,opts)=>{signal=opts.signal;return new Promise(()=>{});}});
 assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'unavailable'});assert.equal(signal.aborted,true);assert.equal(s.events.filter(e=>e[0]==='fetch').length,1);assert.deepEqual(s.events.at(-1)[1],{outcome:'unavailable',usage:null});
 s=setup({fetcher:async()=>{throw Error('private key or body');}});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'unavailable'});assert.equal(s.events.filter(e=>e[0]==='fetch').length,1);
});
test('malformed usage, usage overflow, incomplete response and settlement failure fail closed',async()=>{
 let s=setup({fetcher:async()=>response({prompt_tokens:1,completion_tokens:1,total_tokens:7})});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'invalid_response'});assert.equal(s.events.at(-1)[1].usage,null);
 s=setup({fetcher:async()=>response({prompt_tokens:1,completion_tokens:21,total_tokens:22})});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'usage_exceeded'});assert.equal(s.events.at(-1)[1].usage.outputTokens,21);
 s=setup({fetcher:async()=>response(usage,{finish_reason:'tool_calls',message:{content:'unsafe',tool_calls:[{}]}})});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'incomplete'});assert.equal(s.events.at(-1)[1].usage.totalTokens,14);
 s=setup({settleError:true});assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'budget_unavailable'});
});

test('missing or invalid logical call identity fails before redaction or reservation',async()=>{
 const s=setup();
 for(const callId of [undefined,null,'','same-run','not-a-uuid']) assert.deepEqual(await s.provider.complete({...input,callId}),{ok:false,reason:'invalid_input'});
 assert.deepEqual(s.events,[]);
});
test('reservation keys distinguish turns and companies but deny duplicate attempts',async()=>{
 const s=setup(), seen=new Set();
 const reserve=s.deps.budget.reserve;
 s.deps.budget.reserve=async(r)=>{
  const key=JSON.stringify([r.companyId,r.runId,r.callId,r.attempt]);
  if(seen.has(key))return null;
  seen.add(key);
  return reserve(r);
 };
 assert.equal((await s.provider.complete({...input,callId:CALL.toUpperCase()})).ok,true);
 assert.deepEqual(await s.provider.complete(input),{ok:false,reason:'budget_exhausted'});
 assert.equal((await s.provider.complete({...input,callId:NEXT})).ok,true);
 assert.equal((await s.provider.complete({...input,companyId:B})).ok,true);
 assert.equal(seen.size,3);assert.equal(s.events.filter(e=>e[0]==='fetch').length,3);
});

test('post-reservation authorization refusal never dispatches, including on retry, and settles conservatively',async()=>{
 const s=setup();let checks=0;
 const p=createOpenAIModelProvider(env,{...s.deps,beforeDispatch:async(co,run,call)=>{
  checks++;assert.equal(co,A);assert.equal(run,input.runId);assert.equal(call,CALL);
  assert.equal(s.events.at(-1)[0],'reserve');return false;
 }});
 assert.deepEqual(await p.complete(input),{ok:false,reason:'unavailable'});
 assert.equal(checks,1);assert.equal(s.events.some(e=>e[0]==='fetch'),false);
 assert.deepEqual(s.events.at(-1)[1],{outcome:'unavailable',usage:null});
 const retry=setup({fetcher:async()=>new Response(null,{status:429})});let allowed=0;
 const rp=createOpenAIModelProvider(env,{...retry.deps,beforeDispatch:async()=>++allowed===1});
 assert.deepEqual(await rp.complete(input),{ok:false,reason:'unavailable'});
 assert.equal(retry.events.filter(e=>e[0]==='fetch').length,1);
 assert.deepEqual(retry.events.filter(e=>e[0]==='settle').map(e=>e[1].outcome),['rate_limited','unavailable']);
});

test('reasoning effort is sent only when configured, normalized, and an unknown value keeps the adapter off',async()=>{
 const body=async(e)=>{const s=setup();const p=createOpenAIModelProvider(e,s.deps);assert.equal((await p.complete(input)).ok,true);return JSON.parse(s.events.find(x=>x[0]==='fetch')[2].body);};
 assert.equal('reasoning_effort' in await body(env),false);
 assert.equal('reasoning_effort' in await body({...env,WORKFORCE_MODEL_REASONING_EFFORT:'  '}),false);
 const low=await body({...env,WORKFORCE_MODEL_REASONING_EFFORT:' Low '});
 assert.equal(low.reasoning_effort,'low');assert.equal(low.max_completion_tokens,20);assert.equal('tools' in low,false);
 for(const v of ['none','minimal','medium','high','xhigh'])assert.equal((await body({...env,WORKFORCE_MODEL_REASONING_EFFORT:v})).reasoning_effort,v);
 const {deps}=setup();
 for(const v of ['max-ish','fast','lowest','{"x":1}'])assert.equal(createOpenAIModelProvider({...env,WORKFORCE_MODEL_REASONING_EFFORT:v},deps),null);
});
test('a reasoning model that runs out of budget still fails closed as incomplete',async()=>{
 const s=setup({fetcher:async()=>response({prompt_tokens:10,completion_tokens:20,total_tokens:30},{finish_reason:'length',message:{content:''}})});
 const p=createOpenAIModelProvider({...env,WORKFORCE_MODEL_REASONING_EFFORT:'low'},s.deps);
 assert.deepEqual(await p.complete(input),{ok:false,reason:'incomplete'});
 assert.deepEqual(s.events.at(-1)[1],{outcome:'incomplete',usage:{inputTokens:10,outputTokens:20,totalTokens:30}});
 const sent=JSON.parse(s.events.find(e=>e[0]==='fetch')[2].body);assert.equal(sent.reasoning_effort,'low');assert.equal(sent.max_completion_tokens,20);
});

const KEY_A='openai-chat:'+A, KEY_B='openai-chat:'+B;
test('outage breaker: three 5xx or timeouts for a company fail fast with no reservation until the cooldown ends',async()=>{
 let now=0, status=503;const circuit=new ProviderCircuitBreaker({failureThreshold:3,cooldownMs:60_000,now:()=>now});
 const s=setup({fetcher:async()=>status===200?response():new Response('private',{status})});
 const provider=createOpenAIModelProvider(env,{...s.deps,circuit});
 for(let i=0;i<3;i++)assert.deepEqual(await provider.complete(input),{ok:false,reason:'unavailable'});
 const before=s.events.length;
 assert.deepEqual(await provider.complete(input),{ok:false,reason:'unavailable'});
 assert.deepEqual(s.events.slice(before).map(e=>e[0]),['redact','redact']);
 now=60_000;status=200;
 assert.equal((await provider.complete(input)).ok,true);
 assert.equal(circuit.state(KEY_A),null);
});
test('outage breaker: company B keeps calling the provider while company A is cut off',async()=>{
 const circuit=new ProviderCircuitBreaker({failureThreshold:2});
 const s=setup({fetcher:async(_url,opts)=>JSON.parse(opts.body).messages[1].content==='from A'?new Response('',{status:502}):response()});
 const provider=createOpenAIModelProvider(env,{...s.deps,circuit});
 const a={...input,prompt:'from A'}, b={...input,companyId:B,callId:NEXT,prompt:'from B'};
 for(let i=0;i<3;i++)assert.deepEqual(await provider.complete(a),{ok:false,reason:'unavailable'});
 assert.equal(s.events.filter(e=>e[0]==='fetch').length,2);
 assert.ok(circuit.state(KEY_A).openUntilMs>0);
 assert.equal((await provider.complete(b)).ok,true);
 assert.equal(circuit.state(KEY_B),null);assert.equal(s.events.filter(e=>e[0]==='fetch').length,3);
});
test('outage breaker: rate limits, quota and other account refusals are answers, not outages',async()=>{
 const circuit=new ProviderCircuitBreaker({failureThreshold:1});
 for(const status of [429,401,403,400,404]){
  const s=setup({fetcher:async()=>new Response('',{status})});
  const provider=createOpenAIModelProvider(env,{...s.deps,circuit});
  await provider.complete(input);await provider.complete(input);
  assert.equal(circuit.state(KEY_A),null,String(status));
 }
 const s=setup({fetcher:async()=>{throw Error('network');}});
 await createOpenAIModelProvider(env,{...s.deps,circuit}).complete(input);
 assert.equal(circuit.state(KEY_A).failures,1);
});
test('outage breaker: after the cooldown only one probe runs at a time; a failed probe reopens at once',async()=>{
 let now=0;const circuit=new ProviderCircuitBreaker({failureThreshold:1,cooldownMs:1_000,now:()=>now});
 let release;const gate=new Promise(r=>{release=r;});let mode='down';
 const s=setup({fetcher:async()=>{if(mode==='down')return new Response('',{status:500});await gate;return mode==='up'?response():new Response('',{status:500});}});
 const provider=createOpenAIModelProvider(env,{...s.deps,circuit});
 await provider.complete(input);
 now=1_000;mode='up';
 const first=provider.complete(input);
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(await provider.complete({...input,callId:NEXT}),{ok:false,reason:'unavailable'});
 assert.equal(s.events.filter(e=>e[0]==='fetch').length,2);
 release();assert.equal((await first).ok,true);
 assert.equal((await provider.complete({...input,callId:NEXT})).ok,true);
 mode='down';await provider.complete(input);now=2_000;mode='probe-fails';
 const probe=provider.complete(input);await probe;
 assert.deepEqual(await provider.complete(input),{ok:false,reason:'unavailable'});
 assert.ok(circuit.state(KEY_A).openUntilMs>now);
});
test('outage breaker: refused dispatch is not an outage and an injected transport has no shared breaker',async()=>{
 const circuit=new ProviderCircuitBreaker({failureThreshold:1});
 let s=setup();
 assert.deepEqual(await createOpenAIModelProvider(env,{...s.deps,circuit,beforeDispatch:async()=>false}).complete(input),{ok:false,reason:'unavailable'});
 assert.equal(s.events.some(e=>e[0]==='fetch'),false);assert.equal(circuit.state(KEY_A),null);
 s=setup({fetcher:async()=>new Response('',{status:500})});
 for(let i=0;i<5;i++)await s.provider.complete(input);
 assert.equal(s.events.filter(e=>e[0]==='fetch').length,5);
});

test('trusted domain policy clamps output, refuses oversized input and cannot be bypassed on retry',async()=>{
 const s=setup();const limits={revision:'v1',maxInputTokens:400,maxOutputTokens:8,maxTotalTokens:408};
 const resolveTokenPolicy=async id=>{assert.deepEqual(id,{companyId:A,runId:input.runId,callId:CALL});return limits;};
 const p=createOpenAIModelProvider({...env,WORKFORCE_MODEL_DOMAIN_POLICY_REQUIRED:'true'},{...s.deps,resolveTokenPolicy});
 assert.ok(p);assert.equal((await p.complete(input)).ok,true);
 assert.equal(JSON.parse(s.events.find(x=>x[0]==='fetch')[2].body).max_completion_tokens,8);
 assert.equal((await p.complete({...input,prompt:'x'.repeat(500)})).ok,false);
 assert.equal(s.events.filter(x=>x[0]==='fetch').length,1);
 assert.equal(createOpenAIModelProvider({...env,WORKFORCE_MODEL_DOMAIN_POLICY_REQUIRED:'true'},s.deps),null);
 const retry=setup({fetcher:async()=>new Response(null,{status:429})});
 const rp=createOpenAIModelProvider(env,{...retry.deps,resolveTokenPolicy});
 assert.deepEqual(await rp.complete(input),{ok:false,reason:'budget_exhausted'});
 assert.equal(retry.events.filter(x=>x[0]==='fetch').length,1);
});
test('changed or revoked field exception after reservation refuses transport',async()=>{
 const s=setup();let calls=0;
 const p=createOpenAIModelProvider(env,{...s.deps,resolveTokenPolicy:async()=>++calls===1?{revision:'v1:receipt',maxInputTokens:400,maxOutputTokens:8,maxTotalTokens:408}:null});
 assert.deepEqual(await p.complete(input),{ok:false,reason:'unavailable'});
 assert.equal(s.events.some(e=>e[0]==='fetch'),false);
 assert.equal(s.events.at(-1)[1].outcome,'unavailable');
});


test('native donor context-window preflight reserves output room and never dispatches oversized redacted input',async()=>{
 const {planContextBudget,readContextWindow}=await import('../../server/intelligence/context-budget.ts');
 assert.deepEqual(planContextBudget(280,20,300),{inputTokens:280,reservedOutputTokens:20,contextWindow:300,acceptedInputTokens:280,compactionRequired:false});
 assert.equal(planContextBudget(281,20,300).compactionRequired,true);
 for(const bad of [NaN,0,-1,1.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>planContextBudget(10,20,bad),/Invalid context budget/);
 assert.throws(()=>planContextBudget(10,300,300),/Invalid context budget/);
 assert.equal(readContextWindow(undefined),undefined);
 const s=setup();
 for(const v of ['0','-1','1','1.5','1e5','Infinity','9007199254740992'])assert.equal(createOpenAIModelProvider({...env,WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS:v},s.deps),null);
 assert.deepEqual(s.events,[]);
 // Redacted system [redacted] (10 bytes) + hello (5) + framing (256) + output (20) = 291.
 const blocked=createOpenAIModelProvider({...env,WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS:'290'},s.deps);
 assert.deepEqual(await blocked.complete(input),{ok:false,reason:'invalid_input'});
 assert.deepEqual(s.events.map(e=>e[0]),['redact','redact']);
 const fits=createOpenAIModelProvider({...env,WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS:'291'},s.deps);
 assert.equal((await fits.complete(input)).ok,true);
 assert.equal(s.events.find(e=>e[0]==='reserve')[1].maxOutputTokens,20);
 const unicode=setup();
 const u=createOpenAIModelProvider({...env,WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS:'291'},unicode.deps);
 assert.deepEqual(await u.complete({...input,prompt:'😀😀'}),{ok:false,reason:'invalid_input'});
 assert.equal(unicode.events.some(e=>e[0]==='reserve'||e[0]==='fetch'),false);
});
