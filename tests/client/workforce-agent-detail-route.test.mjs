// #1344: the agent detail screen is routed, reachable from the roster, and reads with the roster's company scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the agent detail screen has a route and each roster row links to it', () => {
  assert.match(read('client/src/App.tsx'), /<Route path="\/app\/workforce\/agents\/:agentId" component=\{WorkforceAgentDetail\} \/>/);
  const roster = read('client/src/pages/workforce/Roster.tsx');
  assert.match(roster, /agentDetailHref = \(agentId: string\): string => `\/app\/workforce\/agents\/\$\{encodeURIComponent\(agentId\)\}`/);
  assert.match(roster, /<Link href=\{agentDetailHref\(item\.id\)\}/);
});

test('the detail read is tied to the current company and actor, and dropped if the session changes', () => {
  const page = read('client/src/pages/workforce/AgentDetail.tsx');
  assert.match(page, /expectedCompanyId: companyId, expectedActorId: actorId/);
  assert.match(page, /enabled: agentId !== "" && scope\.valid/);
  assert.match(page, /if \(!sameScope\(companyId, actorId\)\) throw/);
  assert.match(page, /detail\.agentId !== agentId/);
});
