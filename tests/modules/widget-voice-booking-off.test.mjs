// #196: voice chat widget booking is off for launch (owner decision 2026-12-23). The old route wrote the legacy
// appointments table, which the calendar never reads. The route stays registered for older embedded widgets but
// refuses without writing, and new sessions are never offered the booking tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const SOURCE = readFileSync(new URL('../../server/modules/widget/widget-session-tool-routes.ts', import.meta.url), 'utf8');

test('mounted voice booking route refuses with no database, lead or bridge access', { timeout: 60000 }, async () => {
  const scenario = fileURLToPath(new URL('./support/widget-voice-booking-scenario.mjs', import.meta.url));
  // An unreachable database: any query would fail the request with a 500 instead of the 503 refusal.
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: 'postgres://nobody@127.0.0.1:1/unreachable', JWT_SECRET: 'widget-voice-booking-test' };
  delete env.AUTH_DATABASE_URL;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', scenario], { env, timeout: 50000, maxBuffer: 1024 * 1024 });
    assert.match(stdout, /WIDGET_VOICE_BOOKING_OFF_OK/);
  } catch (error) {
    assert.fail('widget voice booking scenario failed: ' + (error.stderr || error.stdout || error.message));
  }
});

test('the refusal route body writes, captures and emits nothing', () => {
  const start = SOURCE.indexOf("router.post('/widget/session/:sessionId/book-appointment'");
  assert.ok(start >= 0, 'route is still registered for older embedded widgets');
  const next = SOURCE.indexOf('\nrouter.', start + 1);
  const body = SOURCE.slice(start, next === -1 ? undefined : next);
  assert.match(body, /res\.status\(503\)\.json\(WIDGET_VOICE_BOOKING_UNAVAILABLE\)/);
  for (const forbidden of [/\.insert\(/, /\bdb\./, /captureLead/, /emitBridgeEvent/, /widgetStorage/]) {
    assert.doesNotMatch(body, forbidden);
  }
  assert.doesNotMatch(SOURCE, /\.insert\(appointments\)|emitBridgeEvent|captureLead/);
});

test('new voice sessions are never offered the booking tool or told they can book', () => {
  assert.match(SOURCE, /export const WIDGET_VOICE_BOOKING_ENABLED = false;/);
  assert.match(SOURCE, /const appointmentEnabled = WIDGET_VOICE_BOOKING_ENABLED && \(/);
  assert.match(SOURCE, /appointmentBookingEnabled: WIDGET_VOICE_BOOKING_ENABLED && \(/);
  const toolAt = SOURCE.indexOf("name: 'book_appointment'");
  const guardAt = SOURCE.lastIndexOf('if (appointmentEnabled) {', toolAt);
  assert.ok(toolAt > 0 && guardAt > 0 && toolAt - guardAt < 400, 'book_appointment sits inside the appointmentEnabled guard');
});
