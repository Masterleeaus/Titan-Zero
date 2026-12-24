// #788 step 2b: migration 0098 creates the public chat widget's tables and the reply claims it needs.
// Runs on a disposable database only (TENANT_PG_DISPOSABLE=true): fresh, repeat, two-business isolation,
// the widget-to-chatbot link, the public lookup, and rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {enabled, createScratchDatabase, buildChain, readMigration} from './support/tenancy-migration-chain.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PUBLIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PUBLIC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TABLES = ['widget_chatbot_configs', 'widget_embed_keys', 'widget_rate_limits', 'chatbot_reply_turns', 'chatbot_staff_drafts'];

async function asTenant(client, company, fn) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL ROLE desk_app');
    await client.query("SELECT set_config('app.company_id', $1, true)", [company]);
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

async function refused(promise, pattern) {
  await assert.rejects(promise, pattern);
}

test('0098 chat widget tables: fresh, repeat, isolation, chatbot link, public lookup and rollback', {skip: !enabled, timeout: 60000}, async () => {
  const scratch = await createScratchDatabase();
  const client = new pg.Client({connectionString: scratch.url});
  await client.connect();
  try {
    await buildChain(client);
    const up = readMigration('0098_chatbot_widget_reply_tables');
    await client.query(up);
    await client.query(up); // reapplying changes nothing
    for (const t of TABLES) {
      const {rows} = await client.query('SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1)', ['public.' + t]);
      assert.equal(rows[0]?.relrowsecurity, true, `${t} has row-level security`);
    }

    await client.query(`INSERT INTO chatbots (id, company_id, title) VALUES ('bot-a', $1, 'A'), ('bot-b', $2, 'B')`, [A, B]);
    await client.query(`INSERT INTO chatbot_conversations (id, company_id, chatbot_id, session_id) VALUES ('conv-a', $1, 'bot-a', 's1'), ('conv-b', $2, 'bot-b', 's2')`, [A, B]);
    await client.query(`INSERT INTO widget_chatbot_configs (company_id, chatbot_id, public_id, title) VALUES ($1, 'bot-a', $2, 'Ask A'), ($3, 'bot-b', $4, 'Ask B')`, [A, PUBLIC_A, B, PUBLIC_B]);

    // A widget can only point at a chatbot of its own business.
    await refused(client.query(`INSERT INTO widget_chatbot_configs (company_id, chatbot_id, public_id, title) VALUES ($1, 'bot-b', gen_random_uuid(), 'x')`, [A]), /widget_chatbot_configs_chatbot_fk/);
    // One widget per chatbot, and a public id names one row across all businesses.
    await refused(client.query(`INSERT INTO widget_chatbot_configs (company_id, chatbot_id, public_id, title) VALUES ($1, 'bot-a', gen_random_uuid(), 'x')`, [A]), /widget_chatbot_configs_company_chatbot_uidx/);
    await client.query(`INSERT INTO chatbots (id, company_id, title) VALUES ('bot-b2', $1, 'B2')`, [B]);
    await refused(client.query(`INSERT INTO widget_chatbot_configs (company_id, chatbot_id, public_id, title) VALUES ($1, 'bot-b2', $2, 'x')`, [B, PUBLIC_A]), /widget_chatbot_configs_public_id_idx/);
    await refused(client.query(`INSERT INTO widget_chatbot_configs (company_id, chatbot_id, public_id, title, primary_color) VALUES ($1, 'bot-b2', gen_random_uuid(), 'x', 'red')`, [B]), /widget_chatbot_configs_color_chk/);
    // A reply claim must belong to a conversation of the same business.
    await refused(client.query(`INSERT INTO chatbot_reply_turns (company_id, conversation_id, turn_key, state, claimed_at) VALUES ($1, 'conv-b', 'msg:1', 'pending', now())`, [A]), /chatbot_reply_turns_company_conversation_fk/);

    // The public routes resolve the business from the public id on the app's own role.
    const lookup = await client.query('SELECT company_id FROM widget_chatbot_configs WHERE public_id = $1', [PUBLIC_B]);
    assert.deepEqual(lookup.rows.map((r) => r.company_id), [B]);

    // The restricted role sees and writes only its own business.
    await client.query(`INSERT INTO widget_embed_keys (company_id, key_id, sealed) VALUES ($1, 'k1', '"sealed-a"'), ($2, 'k1', '"sealed-b"')`, [A, B]);
    await asTenant(client, A, async () => {
      for (const t of ['widget_chatbot_configs', 'widget_embed_keys']) {
        const {rows} = await client.query(`SELECT DISTINCT company_id FROM ${t}`);
        assert.deepEqual(rows.map((r) => r.company_id), [A], `${t} shows business A only`);
      }
      const other = await client.query('SELECT 1 FROM widget_chatbot_configs WHERE public_id = $1', [PUBLIC_B]);
      assert.equal(other.rowCount, 0, 'B\'s widget is invisible by public id');
      const changed = await client.query(`UPDATE widget_chatbot_configs SET title = 'taken' WHERE company_id = $1`, [B]);
      assert.equal(changed.rowCount, 0, 'B\'s widget cannot be changed');
      await client.query('SAVEPOINT s');
      await refused(client.query(`INSERT INTO widget_rate_limits (company_id, bucket_key, window_start_ms, hits) VALUES ($1, 'b', 0, 1)`, [B]), /row-level security/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await client.query(`INSERT INTO chatbot_reply_turns (company_id, conversation_id, turn_key, state, claimed_at) VALUES ($1, 'conv-a', 'msg:1', 'pending', now())`, [A]);
    });
    await asTenant(client, '', async () => {
      const {rowCount} = await client.query('SELECT 1 FROM widget_chatbot_configs');
      assert.equal(rowCount, 0, 'no business setting means no rows');
    });

    // Rollback refuses while a widget, key or staff draft exists, and drops nothing.
    const down = readMigration('0098_chatbot_widget_reply_tables', 'down');
    await refused(client.query(down), /0098 down refused/);
    await client.query('ROLLBACK').catch(() => {});
    assert.ok((await client.query("SELECT to_regclass('public.widget_chatbot_configs') AS t")).rows[0].t);
    await client.query('DELETE FROM widget_chatbot_configs');
    await refused(client.query(down), /widget signing keys exist/);
    await client.query('ROLLBACK').catch(() => {});
    await client.query('DELETE FROM widget_embed_keys');
    await client.query(`INSERT INTO chatbot_staff_drafts (company_id, id, conversation_id) VALUES ($1, 'd1', 'conv-a')`, [A]);
    await refused(client.query(down), /staff reply drafts exist/);
    await client.query('ROLLBACK').catch(() => {});
    await client.query('DELETE FROM chatbot_staff_drafts');
    await client.query(down);
    for (const t of TABLES) {
      const {rows} = await client.query('SELECT to_regclass($1) AS t', ['public.' + t]);
      assert.equal(rows[0].t, null, `${t} dropped`);
    }
    await client.query(up); // and forward again
  } finally {
    await client.end();
    await scratch.drop();
  }
});
