import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// #1358: campaign call-list contacts must not read as the customer list.
test('campaign call-list contacts are labelled as campaign contacts, not customers', () => {
  const en = JSON.parse(readFileSync(new URL('../../client/src/i18n/locales/en.json', import.meta.url), 'utf8'));
  assert.equal(en.nav.allContacts, 'Campaign contacts');
  assert.equal(en.contacts.title, 'Campaign contacts');
  assert.match(en.contacts.description, /campaign call lists/);
  assert.match(en.contacts.description, /Customers/);
  const staff = readFileSync(new URL('../../client/src/components/TeamMemberSidebar.tsx', import.meta.url), 'utf8');
  assert.match(staff, /url: "\/app\/contacts", icon: UserCheck, label: "Campaign contacts"/);
  assert.doesNotMatch(staff, /label: "All Contacts"/);
});
