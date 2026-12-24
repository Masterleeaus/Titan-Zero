import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { leadFromCall, saveCallLead, normalizeCallDirection } from '../../server/connectors/leads/call-lead.ts';
import { LEAD_SOURCES } from '../../server/connectors/leads/lead-intake.ts';

const A = '00000000-0000-4000-8000-00000000000a';
const at = new Date('2026-12-23T00:00:00Z');
const call = (extra = {}) => ({ id: 'abc-123', engine: 'plivo-openai', companyId: A, phoneNumber: '+61 400 111 222', firstName: 'Sam', lastName: 'Lee', email: 'Sam@Example.com', aiSummary: 'Wants a bond clean', callDirection: 'incoming', ...extra });

test('a qualified call becomes a Lead Inbox lead with a stable call reference', () => {
  assert.ok(LEAD_SOURCES.includes('call'));
  assert.deepEqual(leadFromCall(call(), { category: 'hot', nextAction: 'Book a site visit' }, at), {
    source: 'call', sourceRef: 'call:plivo-openai:abc-123', name: 'Sam Lee', email: 'sam@example.com', phone: '0400111222',
    message: 'Incoming call. Wants a bond clean. Category: hot. Next step: Book a site visit', receivedAt: '2026-12-23T00:00:00.000Z',
  });
  assert.match(leadFromCall(call({ campaignId: 'c1' }), {}, at).message, /^Campaign call/);
  assert.equal(normalizeCallDirection(' INBOUND '), 'incoming');
  assert.equal(normalizeCallDirection('OUTBOUND'), 'outgoing');
  assert.equal(normalizeCallDirection('unknown'), undefined);
  assert.match(leadFromCall(call({callDirection:'inbound'}), {}, at).message, /^Incoming call/);
  assert.match(leadFromCall(call({callDirection:'outbound'}), {}, at).message, /^Outgoing call/);
  assert.match(leadFromCall(call({callDirection:'unknown'}), {}, at).message, /^Call\./);
  assert.equal(leadFromCall(call({ firstName: null, lastName: null, company: 'Acme' }), {}, at).name, 'Acme');
  assert.equal(leadFromCall(call({ engine: 'custom voice/engine' }), {}, at).sourceRef, 'call:custom_voice_engine:abc-123');
});

test('calls with no usable contact, no id or no company are not saved', async () => {
  assert.equal(leadFromCall(call({ phoneNumber: '12', email: null }), {}, at), null);
  assert.equal(leadFromCall(call({ id: '' }), {}, at), null);
  let saves = 0;
  const store = { async save(companyId, lead) { saves++; assert.equal(companyId, A); return { leadId: lead.sourceRef, created: true, customerLeadId: null }; } };
  assert.equal(await saveCallLead(store, call({ companyId: null }), {}, at), null);
  assert.equal(await saveCallLead(store, call({ companyId: 'not-a-uuid' }), {}, at), null);
  assert.equal(saves, 0);
  assert.deepEqual(await saveCallLead(store, call({ companyId: A.toUpperCase() }), {}, at), { leadId: 'call:plivo-openai:abc-123', created: true, customerLeadId: null });
  assert.equal(saves, 1);
});

test('the call processor saves qualified calls to the Lead Inbox, and the old CRM page redirects there', () => {
  const processor = readFileSync(new URL('../../server/engines/crm/lead-processor.service.ts', import.meta.url), 'utf8');
  assert.match(processor, /await saveCallLead\(createPostgresLeadInboxStore\(\{ pool \}\), \{ \.\.\.callData, phoneNumber: resolvedPhone === 'Unknown' \? null : resolvedPhone, callDirection: normalizeCallDirection\(callData.callDirection\) \?\? null \}/);
  const app = readFileSync(new URL('../../client/src/App.tsx', import.meta.url), 'utf8');
  const native = app.slice(app.indexOf("function UserRouter()"), app.indexOf("function TeamMemberRouter()"));
  const legacy = app.slice(app.indexOf("function TeamMemberRouter()"));
  assert.match(native, /<Route path="\/app\/crm"><Redirect to=\{contactsHref\("leads",true\)\} \/><\/Route>/);
  assert.match(native, /<Route path="\/app\/lead-inbox"><Redirect to=\{contactsHref\("leads",true\)\} \/><\/Route>/);
  assert.match(legacy, /<Route path="\/app\/crm"><Redirect to="\/app\/lead-inbox" \/><\/Route>/);
  const contacts = readFileSync(new URL('../../client/src/pages/ContactsPage.tsx', import.meta.url), 'utf8');
  assert.match(contacts, /<LeadInboxPage key=\{key\}\/>/);
  assert.doesNotMatch(app, /CRMPage/);
  assert.match(legacy, /<Route path="\/app\/lead-inbox" component=\{LeadInboxPage\} \/>/);
  const tools = readFileSync(new URL('../../client/src/pages/ToolsPage.tsx', import.meta.url), 'utf8');
  assert.match(tools, /url: "\/app\/lead-inbox"/);
  assert.doesNotMatch(tools, /url: "\/app\/crm"/);
});
