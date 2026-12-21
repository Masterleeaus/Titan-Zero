// #489 / #1218: durable send record for approved Agent Team customer emails (migration 0085), on real PostgreSQL with
// the restricted desk_app role and row-level security. Skipped unless TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './support/tenancy-migration-chain.mjs';
import { createPostgresCustomerEmailOutbox } from '../../server/workforce/tools/customer-email-outbox.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const KEY = 'a'.repeat(64);
const KEY2 = 'b'.repeat(64);
const message = (overrides = {}) => ({
  companyId: A, idempotencyKey: KEY, to: 'pat@example.test', subject: 'Your quote', text: 'Hello',
  headers: { 'X-Titan-Source': 'agent-team' }, approvedBy: 'dashboard:owner-1', signal: new AbortController().signal, ...overrides,
});

async function asTenant(pool, companyId, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE desk_app');
    await client.query("SELECT set_config('app.company_id', $1, true)", [companyId]);
    return await work(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

test('customer email send records are claimed once, tenant scoped, settled once and never dropped', { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const db = new pg.Client({ connectionString: scratch.url });
  const pool = new pg.Pool({ connectionString: scratch.url, max: 8 });
  try {
    await db.connect();
    await ensureRestrictedRole(db);
    await db.query(readMigration('0085_workforce_customer_email_outbox'));

    // Six concurrent attempts with one key reach the provider once.
    const calls = [];
    const outbox = createPostgresCustomerEmailOutbox(pool, async (m) => {
      calls.push(m);
      await new Promise((r) => setTimeout(r, 20));
      return { status: 'sent', messageId: `smtp-${calls.length}` };
    });
    const raced = await Promise.all(Array.from({ length: 6 }, () => outbox.sendOnce(message())));
    assert.equal(calls.length, 1);
    assert.equal(raced.filter((r) => r.status === 'sent').length >= 1, true);
    assert.ok(raced.every((r) => r.status === 'sent' || r.status === 'unknown'));
    assert.deepEqual(await outbox.readReceipt({ companyId: A, idempotencyKey: KEY }), { status: 'sent', messageId: 'smtp-1' });
    assert.deepEqual(await outbox.sendOnce(message()), { status: 'sent', messageId: 'smtp-1' });
    assert.deepEqual(await outbox.sendOnce(message({ text: 'Changed' })), { status: 'rejected' });
    assert.equal(calls.length, 1);

    // The record names the approver and holds a digest, not the address or body.
    const { rows } = await db.query('SELECT * FROM public.workforce_customer_email_outbox');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].approved_by, 'dashboard:owner-1');
    assert.match(rows[0].payload_sha256, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(rows[0]).includes('example.test') && !JSON.stringify(rows[0]).includes('Hello'));

    // Another company neither sees nor touches company A's record, and may use the same key itself.
    assert.deepEqual(await outbox.readReceipt({ companyId: B, idempotencyKey: KEY }), { status: 'absent' });
    await asTenant(pool, B, async (client) => {
      const seen = await client.query('SELECT company_id FROM public.workforce_customer_email_outbox');
      assert.equal(seen.rows.length, 0);
      await assert.rejects(client.query(
        'INSERT INTO public.workforce_customer_email_outbox(company_id, idempotency_key, payload_sha256, approved_by) VALUES ($1,$2,$2,$3)',
        [A, KEY2, 'x']));
    });
    assert.equal((await outbox.sendOnce(message({ companyId: B }))).status, 'sent');
    assert.equal(calls.length, 2);

    // A settled row cannot be settled again, and its identity cannot change, even by the table owner.
    await assert.rejects(db.query("UPDATE public.workforce_customer_email_outbox SET status='rejected', provider_message_id=NULL WHERE company_id=$1", [A]), /already settled/);
    await asTenant(pool, A, async (client) => {
      await assert.rejects(client.query("UPDATE public.workforce_customer_email_outbox SET approved_by='someone-else'"));
      await assert.rejects(client.query('DELETE FROM public.workforce_customer_email_outbox'));
    });

    // A lost reply settles as unknown and is never resent.
    const lost = createPostgresCustomerEmailOutbox(pool, async () => { throw new Error('socket closed'); });
    assert.deepEqual(await lost.sendOnce(message({ idempotencyKey: KEY2 })), { status: 'unknown' });
    assert.deepEqual(await outbox.sendOnce(message({ idempotencyKey: KEY2 })), { status: 'unknown' });
    assert.equal(calls.length, 2);

    // The table refuses a sent row with no provider receipt.
    await assert.rejects(db.query(
      "INSERT INTO public.workforce_customer_email_outbox(company_id, idempotency_key, payload_sha256, approved_by, status, settled_at) VALUES ($1,$2,$2,'x','sent',now())",
      [A, 'c'.repeat(64)]));

    // The down migration refuses while records exist.
    await assert.rejects(db.query(readMigration('0085_workforce_customer_email_outbox', 'down')), /0085 down refused/);
  } finally {
    await pool.end().catch(() => {});
    await db.end().catch(() => {});
    await scratch.drop?.();
  }
});
