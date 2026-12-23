// Run only on the explicitly disposable PostgreSQL server, in a separate random database.
// Holds an actual uncommitted receipt INSERT while the production down migration attempts removal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const enabled = process.env.TENANT_PG_DISPOSABLE === 'true' && Boolean(process.env.TENANT_PG_INTEGRATION_URL);
const migration = name => readFileSync(new URL('../../migrations/' + name + '.sql', import.meta.url), 'utf8');
const company = '11111111-1111-4111-8111-111111111111';
const actor = 'synthetic-actor';
const plan = 'synthetic-plan';
const settings = 'workforce_team_morning_brief_settings';
const slots = 'workforce_team_morning_brief_slots';
const intents = 'tzfd_plugin_checkout_intents';

test('0090/0091 down migrations wait for writers, then refuse to erase committed evidence', { skip: !enabled }, async () => {
  const name = 'rollback_evidence_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Client({ connectionString: process.env.TENANT_PG_INTEGRATION_URL });
  const url = new URL(process.env.TENANT_PG_INTEGRATION_URL);
  url.pathname = '/' + name;
  await admin.connect();
  let created = false;
  const clients = [];
  try {
    await admin.query('CREATE DATABASE ' + name);
    created = true;
    for (let i = 0; i < 3; i++) {
      const c = new pg.Client({ connectionString: url.href });
      await c.connect();
      clients.push(c);
    }
    const [observer, writer, rollback] = clients;
    await observer.query(`
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE users(id varchar PRIMARY KEY);
      CREATE TABLE plans(id varchar PRIMARY KEY);
      CREATE TABLE user_subscriptions(id varchar PRIMARY KEY);
      CREATE TABLE payment_transactions(id varchar PRIMARY KEY);
      INSERT INTO companies VALUES ('${company}');
      INSERT INTO users VALUES ('${actor}');
      INSERT INTO plans VALUES ('${plan}');
    `);
    await rollback.query("SET lock_timeout='10s'");
    const { rows: [{ pid }] } = await rollback.query('SELECT pg_backend_pid() AS pid');
    const cases = [
      ['0090_workforce_team_morning_brief', settings, 'INSERT INTO ' + settings + ' (company_id,enabled,timezone,revision,actor_id) VALUES ($1,true,\'UTC\',1,$2)', [company, actor]],
      ['0090_workforce_team_morning_brief', slots, 'INSERT INTO ' + slots + ' (company_id,local_day,revision) VALUES ($1,\'2026-01-01\',1)', [company]],
      ['0091_tzfd_plugin_checkout_intents', intents, 'INSERT INTO ' + intents + ' (id,company_id,actor_id,connection_id,pairing_revision,request_id,tier,plan_id,price_id,amount_cents) VALUES ($1,$2,$3,$4,\'1234567890.123456\',$5,\'assistant\',$6,\'synthetic-price\',7900)', [randomUUID(),company,actor,randomUUID(),randomUUID(),plan]],
    ];
    for (const [name, table, insert, params] of cases) {
      await observer.query(migration(name));
      await writer.query('BEGIN');
      await writer.query(insert, params);
      // Observe the database's actual wait state instead of relying on sleep timing.
      const outcome = rollback.query(migration(name + '.down')).then(
        () => ({ code: 'unexpected-success' }), error => ({ code: error.code }));
      let waiting = false;
      try {
        for (let i = 0; i < 100; i++) {
          const r = await observer.query(`
            SELECT 1 FROM pg_locks WHERE pid=$1 AND relation=to_regclass($2)
            AND mode='AccessExclusiveLock' AND NOT granted`, [pid, 'public.' + table]);
          if (r.rowCount === 1) { waiting = true; break; }
          await delay(25);
        }
      } finally {
        await writer.query('COMMIT');
      }
      assert.equal((await outcome).code, '55000', 'rollback must refuse after writer commits');
      assert.equal(waiting, true, 'rollback must wait for receipt writer');
      await rollback.query('ROLLBACK');
      assert.equal((await observer.query('SELECT count(*)::int AS count FROM ' + table)).rows[0].count, 1);
      // Prove a genuinely empty schema remains reversible; only synthetic rows are removed here.
      await observer.query('DELETE FROM ' + table);
      await observer.query(migration(name + '.down'));
      assert.equal((await observer.query('SELECT to_regclass($1) AS name', ['public.' + table])).rows[0].name, null);
    }
  } finally {
    await Promise.all(clients.map(c => c.end()));
    if (created) await admin.query('DROP DATABASE ' + name);
    await admin.end();
  }
});
