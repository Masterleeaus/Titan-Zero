// availability.read on canonical booking availability (#489), against a disposable PostgreSQL database.
// The tool runs the real booking service over the client of a withTenant transaction on the restricted desk_app role.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant } from '../../server/infrastructure/database/tenant-context.ts';
import { createReadToolDefinitions } from '../../server/workforce/tools/read-handlers.ts';
import { createTenantAvailabilityBinding } from '../../server/workforce/tools/tenant-availability-binding.ts';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ctx = (companyId) => ({ companyId, signal: new AbortController().signal });
const weekdays = { monday: { enabled: true, start: '09:00', end: '12:00' } };

test('availability.read returns the pinned company’s free slots after confirmed bookings, in calendar-local time', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const admin = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 4 });
  try {
    await admin.connect();
    await ensureRestrictedRole(admin);
    await admin.query('CREATE TABLE users(id varchar PRIMARY KEY,is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)');
    await admin.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
    await admin.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
    await admin.query(readMigration('0010c_chatbot'));
    await admin.query(readMigration('0014_workforce_tool_tables'));
    await admin.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')", [A, B]);
    for (const m of ['0044_clients_properties', '0046_business_services', '0047_quote_job_foundation', '0049_job_visits', '0050_business_api_authority', '0051_quote_price_snapshots', '0052_chatbot_booking_tables', '0053_chatbot_booking_service_link', '0086_booking_calendar_settings','0088_booking_series']) {
      await admin.query(readMigration(m));
    }
    await admin.query('GRANT USAGE ON SCHEMA public TO desk_app');

    const calendar = async (company, name, timezone) =>
      (await admin.query('INSERT INTO chatbot_booking_calendars(company_id,name,timezone,availability) VALUES($1,$2,$3,$4) RETURNING id', [company, name, timezone, JSON.stringify(weekdays)])).rows[0].id;
    const calA = await calendar(A, 'Main', 'Australia/Melbourne');
    const calB = await calendar(B, 'Other', 'UTC');
    const book = (company, cal, start, end, status) =>
      admin.query(
        "INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,customer_email,starts_at,ends_at,status) VALUES($1,$2,'Private Customer','private@example.test',$3,$4,$5)",
        [company, cal, start, end, status],
      );
    // Monday 11 January 2027, Melbourne (UTC+11). 10:00 to 11:00 local is booked; 11:00 to 12:00 is only waitlisted.
    await book(A, calA, '2027-01-10T23:00:00Z', '2027-01-11T00:00:00Z', 'confirmed');
    await book(A, calA, '2027-01-11T00:00:00Z', '2027-01-11T01:00:00Z', 'waitlisted');
    // Company B's whole morning is booked; it must not affect A.
    await book(B, calB, '2027-01-11T09:00:00Z', '2027-01-11T12:00:00Z', 'confirmed');

    const binding = createTenantAvailabilityBinding({ pool, appRole: 'desk_app', now: () => new Date('2026-12-15T00:00:00Z') });
    let genericCalls = 0;
    const generic = { run: (companyId, work) => withTenant(pool, companyId, async client => {
      genericCalls++;
      return work({ async query(text, values) {
        const result = await client.query(text, [...values]);
        return { rows: result.rows, rowCount: result.rows.length };
      }});
    }, { appRole: 'desk_app' }) };
    // Match production composition: both bindings are present.
    const tool = createReadToolDefinitions({}, undefined, generic, binding).find((d) => d.id === 'availability.read');

    const a = await tool.handler({ date: '2027-01-11', durationMinutes: 60 }, ctx(A));
    assert.equal(a.calendarId, calA);
    assert.equal(a.timezone, 'Australia/Melbourne');
    assert.deepEqual(a.slots.map((s) => [s.localStart, s.localEnd]), [['09:00', '10:00'], ['11:00', '12:00']]);
    assert.equal(a.busyCount, 1);
    assert.ok(!JSON.stringify(a).includes('private@example.test'));
    assert.ok(!JSON.stringify(a).includes('Private Customer'));

    const b = await tool.handler({ date: '2027-01-11', durationMinutes: 60 }, ctx(B));
    assert.equal(b.calendarId, calB);
    assert.deepEqual(b.slots, []);

    // Another company's calendar is not visible, so it is refused as not found. A Tuesday has no hours.
    await assert.rejects(tool.handler({ date: '2027-01-11', calendarId: calB }, ctx(A)), /Calendar not found/);
    assert.deepEqual((await tool.handler({ date: '2027-01-12' }, ctx(A))).slots, []);

    assert.equal(genericCalls, 0, 'availability must use its canonical binding, never the generic legacy handler');
    // Reads change nothing.
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM chatbot_appointments')).rows[0].n, 3);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM chatbot_appointments WHERE version<>1')).rows[0].n, 0);
  } finally {
    await pool.end();
    await admin.end();
    await scratch.drop();
  }
});
