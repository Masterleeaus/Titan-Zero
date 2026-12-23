import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MODE_ICONS} from '../../client/src/lib/mode-navigation-icons.ts';
import { MODE_DESTINATIONS, selectedMode, destinationForMode, destinationForPath } from '../../client/src/lib/mode-navigation.ts';
test('all modes have unique, stable deep links', () => {
  assert.deepEqual(MODE_DESTINATIONS.map(x => x.id), ['marketing', 'inbox', 'chatbot']);
  assert.equal(new Set(MODE_DESTINATIONS.map(x => x.href)).size, 3);
  assert.equal(destinationForMode('chatbot').href, '/app/chatbot-builder');
});
test('reload and route selection derive from URL, not client tenant storage', () => {
  assert.equal(selectedMode('/app/modes/inbox'), 'inbox');
  assert.equal(selectedMode('/app/modes/marketing?tab=flows'), 'marketing');
  assert.equal(selectedMode('/app/chatbot-inbox'), 'inbox');
  assert.equal(selectedMode('/app/chatbot-builder'), 'chatbot');
  assert.equal(selectedMode('/app/chatbot-builder/wizard/abc?step=train'), 'chatbot');
});
test('unknown navigation mode fails explicitly', () => {
  assert.equal(destinationForMode('inbox').label, 'Omnichannel Inbox');
  assert.throws(() => destinationForMode('not-a-mode'), /Unknown/);
});

test('company query parameter cannot choose the destination', () => {
  assert.equal(destinationForPath('/app/modes/inbox?companyId=other').id, 'inbox');
  assert.equal(destinationForPath('/app/settings?companyId=other'), null);
});

test('every mounted mode navigation icon is a defined renderable component', () => {
  assert.deepEqual(Object.keys(MODE_ICONS).sort(), MODE_DESTINATIONS.map(x => x.id).sort());
  for (const destination of MODE_DESTINATIONS) {
    assert.match(renderToStaticMarkup(createElement(MODE_ICONS[destination.id])), /<svg/);
  }
});
