// Mounted internal API v1 staff reads (#1407 plan item 7) against disposable PostgreSQL: owner/admin only,
// names and roles only, the staff member's own hours and time off, and two-business isolation.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const SAM = '55555555-5555-4555-8555-555555555555', ALEX = '66666666-6666-4666-8666-666666666666', BETA = '77777777-7777-4777-8777-777777777777';
const { db, call, owner, admin, member, other, close } = await startApiV1({ staffHours: true });
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.data; };
const week = { monday: { enabled: true, start: '08:00', end: '16:00' } };

try {
  await db.query('INSERT INTO users(id,name) VALUES($1,$2),($3,$4),($5,$6)', [SAM, 'Sam Cleaner', ALEX, 'Alex Cleaner', BETA, 'Beta Cleaner']);
  await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$4,'member'),($2,$4,'admin'),($3,$5,'member')", [SAM, ALEX, BETA, A, B]);
  await db.query("INSERT INTO chatbot_booking_staff_hours(company_id,staff_user_id,timezone,availability) VALUES($1,$2,'Australia/Melbourne',$3)", [A, SAM, week]);
  await db.query(`INSERT INTO chatbot_booking_staff_time_off(company_id,staff_user_id,starts_at,ends_at,reason) VALUES
    ($1,$2,'2027-01-10T00:00:00Z','2027-01-12T00:00:00Z','Holiday'),($1,$2,'2027-02-01T00:00:00Z','2027-02-02T00:00:00Z',NULL),
    ($1,$2,'2027-06-01T00:00:00Z','2027-06-02T00:00:00Z','Later'),($3,$4,'2027-01-10T00:00:00Z','2027-01-11T00:00:00Z','Beta leave')`, [A, SAM, B, BETA]);

  // Directory: owner or admin only; names and roles, never login fields; each business sees its own.
  assert.equal((await call('GET', '/staff')).status, 401);
  assert.equal((await call('GET', '/staff', member)).status, 403);
  const staff = ok(await call('GET', '/staff', owner));
  assert.deepEqual(staff, [
    { id: ALEX, name: 'Alex Cleaner', companyId: A, role: 'admin' },
    { id: SAM, name: 'Sam Cleaner', companyId: A, role: 'member' },
  ]);
  assert.deepEqual(ok(await call('GET', '/staff?search=sam', admin)).map(s => s.id), [SAM]);
  const page = await call('GET', '/staff?limit=1', owner);
  assert.deepEqual(ok(page).map(s => s.id), [ALEX]);
  assert.deepEqual(ok(await call('GET', `/staff?limit=1&cursor=${page.body.nextCursor}`, owner)).map(s => s.id), [SAM]);
  assert.deepEqual(ok(await call('GET', '/staff', other)).map(s => s.id), [BETA]);
  assert.equal((await call('GET', '/staff?email=x', owner)).status, 400);

  // Hours: the person's own, null when only the calendar's apply; another business's staff are not found.
  const hours = ok(await call('GET', `/staff/${SAM}/hours`, owner));
  assert.equal(hours.staffUserId, SAM); assert.equal(hours.hours.timezone, 'Australia/Melbourne');
  assert.deepEqual(hours.hours.availability, week); assert.equal(hours.hours.version, 1); assert.match(hours.hours.generation, /^[0-9a-f-]{36}$/);
  assert.deepEqual(ok(await call('GET', `/staff/${ALEX}/hours`, admin)), { staffUserId: ALEX, hours: null });
  assert.equal((await call('GET', `/staff/${BETA}/hours`, owner)).status, 404);
  assert.equal((await call('GET', `/staff/${SAM}/hours`, other)).status, 404);
  assert.equal((await call('GET', `/staff/${SAM}/hours`, member)).status, 403);

  // Time off overlapping the range, earliest first, with cursor paging and a 366-day limit.
  const range = 'from=2027-01-01T00:00:00Z&to=2027-03-01T00:00:00Z';
  assert.deepEqual(ok(await call('GET', `/staff/${SAM}/time-off?${range}`, owner)).map(t => [t.startsAt, t.reason]),
    [['2027-01-10T00:00:00.000Z', 'Holiday'], ['2027-02-01T00:00:00.000Z', null]]);
  const first = await call('GET', `/staff/${SAM}/time-off?${range}&limit=1`, owner);
  assert.equal(ok(first).length, 1); assert.ok(first.body.nextCursor);
  assert.equal(ok(await call('GET', `/staff/${SAM}/time-off?${range}&limit=1&cursor=${first.body.nextCursor}`, owner))[0].startsAt, '2027-02-01T00:00:00.000Z');
  assert.equal((await call('GET', `/staff/${SAM}/time-off?${range}`, other)).status, 404);
  assert.equal((await call('GET', `/staff/${BETA}/time-off?${range}`, owner)).status, 404);
  assert.equal((await call('GET', `/staff/${SAM}/time-off?from=2027-01-01T00:00:00Z&to=2028-06-01T00:00:00Z`, owner)).status, 400);
  assert.equal((await call('GET', `/staff/${SAM}/time-off?from=2027-03-01T00:00:00Z&to=2027-01-01T00:00:00Z`, owner)).status, 400);

  // Reads change nothing.
  assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n, 0);
  console.log('API_V1_STAFF_OK');
} finally { await close(); }
