// Pure fake-clock denial tests: no application, database, provider or payment calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createV1RateLimit } from '../../server/api/v1/rate-limit.ts';

function attempt(limit, companyId, id) {
  const headers = {};
  let status = null;
  let body;
  let next = 0;
  limit({user:{companyId,id},ip:'synthetic-ip'}, {
    setHeader:(k,v)=>{headers[k]=v;},
    status:code=>({json:data=>{status=code;body=data;}}),
  }, () => next++);
  return {next,status,body,headers};
}
function accepted(result) { assert.equal(result.next,1);assert.equal(result.status,null); }
function denied(result,seconds) {
  assert.equal(result.next,0);assert.equal(result.status,429);
  assert.equal(result.body.code,'RATE_LIMITED');
  assert.equal(result.headers['Cache-Control'],'no-store');
  assert.equal(result.headers['Retry-After'],String(seconds));
}

test('hard key cap refuses all new active keys without resetting existing counters',()=>{
  let now=0;
  const limit=createV1RateLimit({perMinute:2,maxKeys:2,now:()=>now});
  accepted(attempt(limit,'A','owner'));
  now=1000;accepted(attempt(limit,'B','owner'));
  for(let n=0;n<1000;n++)denied(attempt(limit,'new-company',String(n)),59);
  accepted(attempt(limit,'A','owner'));
  denied(attempt(limit,'A','owner'),59);
  accepted(attempt(limit,'B','owner'));
  denied(attempt(limit,'B','owner'),60);
  now=59999;denied(attempt(limit,'C','owner'),1);
  now=60000;accepted(attempt(limit,'C','owner'));
  denied(attempt(limit,'D','owner'),1);
  denied(attempt(limit,'B','owner'),1);
  now=61000;accepted(attempt(limit,'D','owner'));
  // A was removed only after expiry, not retained as an accidental extra key.
  denied(attempt(limit,'A','owner'),59);
  accepted(attempt(limit,'C','owner'));
});

test('a known key can renew its expired window at capacity, with no extra allocation',()=>{
  let now=0;
  const limit=createV1RateLimit({perMinute:1,maxKeys:1,now:()=>now});
  accepted(attempt(limit,'A','owner'));denied(attempt(limit,'B','owner'),60);
  now=60000;accepted(attempt(limit,'A','owner'));
  denied(attempt(limit,'A','owner'),60);denied(attempt(limit,'B','owner'),60);
  now=120000;accepted(attempt(limit,'B','owner'));
  denied(attempt(limit,'A','owner'),60);
});

test('invalid key cap cannot configure an effectively unbounded limiter',()=>{
  for(const maxKeys of [0,-1,1.5,Infinity,NaN]) {
    assert.throws(()=>createV1RateLimit({perMinute:1,maxKeys}),/key cap/);
  }
});
