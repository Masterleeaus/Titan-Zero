// #196: mount the real widget tool routes and call the voice booking route with a database that cannot be reached.
// A 503 refusal here proves the route answers without touching the database, the lead inbox or bridges.
import assert from 'node:assert/strict';
import express from 'express';

const mod = await import('../../../server/modules/widget/widget-session-tool-routes.ts');
const router = express.Router();
mod.registerWidgetSessionToolRoutes(router, { getAgentEngineType: () => 'openai' });
const app = express();
app.use(express.json());
app.use('/api/public', router);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
try {
  const url = `http://127.0.0.1:${server.address().port}/api/public/widget/session/s1/book-appointment`;
  const body = { sessionToken: 't', customerName: 'Alex', customerPhone: '0400000000', appointmentDate: '2027-01-04', appointmentTime: '10:00' };
  for (let i = 0; i < 2; i++) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { ...mod.WIDGET_VOICE_BOOKING_UNAVAILABLE });
  }
  assert.equal(mod.WIDGET_VOICE_BOOKING_ENABLED, false);
  console.log('WIDGET_VOICE_BOOKING_OFF_OK');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
process.exit(0);
