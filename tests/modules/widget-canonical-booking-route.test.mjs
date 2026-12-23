// #196: the voice widget booking route books through the canonical booking service (voice booking stays on) and no
// longer writes the legacy appointments table or raises booking.created with a legacy id itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ROUTES = readFileSync(new URL('../../server/modules/widget/widget-session-tool-routes.ts', import.meta.url), 'utf8');
const BOOKING = readFileSync(new URL('../../server/modules/widget/widget-canonical-booking.ts', import.meta.url), 'utf8');

test('widget booking route uses the canonical booking module and keeps the voice tool on', () => {
  const start = ROUTES.indexOf("router.post('/widget/session/:sessionId/book-appointment'");
  assert.ok(start >= 0);
  const body = ROUTES.slice(start, ROUTES.indexOf('\nrouter.', start + 1));
  assert.match(body, /await bookWidgetAppointment\(\{ db \}, \{/);
  assert.match(body, /companyId,\n/, 'company comes from the widget row');
  assert.doesNotMatch(body, /req\.body\.companyId|companyId\s*=\s*req\./);
  assert.doesNotMatch(ROUTES, /\.insert\(appointments\)|emitBridgeEvent|captureLead/);
  assert.match(ROUTES, /name: 'book_appointment'/, 'voice sessions are still offered booking');
});

test('canonical widget booking runs on the restricted role and raises events only after commit', () => {
  assert.match(BOOKING, /SET LOCAL ROLE desk_app/);
  assert.match(BOOKING, /set_config\('app\.company_id'/);
  assert.match(BOOKING, /createBookingService\(/);
  assert.match(BOOKING, /bridgeEvent: \(\.\.\.args\) => \{ afterCommit\.push\(args\); \}/);
  const commitAt = BOOKING.indexOf('for (const args of afterCommit)');
  const txEnd = BOOKING.indexOf('outcome = await deps.db.transaction');
  assert.ok(commitAt > txEnd, 'bridge events are sent after the transaction');
  assert.match(BOOKING, /if \(calendars\.length !== 1\) return refuse\(503/);
});
