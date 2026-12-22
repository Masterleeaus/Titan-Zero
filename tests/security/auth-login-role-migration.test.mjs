// #648: static checks for the auth_login migration pair (no database, no dependencies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const stripComments = (sql) => sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const up = stripComments(read('migrations/0074_auth_login_restricted_role.sql'));
const down = stripComments(read('migrations/0074_auth_login_restricted_role.down.sql'));
const journal = JSON.parse(read('migrations/meta/_journal.json'));
const runner = read('scripts/run-safe-migration.mjs');

test('0074 has a matching down file', () => {
  assert.ok(up.length > 0 && down.length > 0);
  assert.ok(fileURLToPath(new URL('../../migrations/0074_auth_login_restricted_role.down.sql', import.meta.url)));
});

test('role is NOLOGIN, unprivileged, and holds no password', () => {
  assert.match(up, /CREATE ROLE auth_login NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION/);
  assert.doesNotMatch(up, /\bPASSWORD\s+'/i);
  assert.doesNotMatch(up, /LOGIN\b(?! NOSUPERUSER)/);
  assert.doesNotMatch(up, /(?<!NO)BYPASSRLS/);
});

test('grants are limited to credential tables and users columns', () => {
  assert.match(up, /GRANT SELECT, INSERT, UPDATE, DELETE ON public\.otp_verifications, public\.refresh_tokens TO auth_login/);
  assert.match(up, /GRANT SELECT \(id, email, password\) ON public\.users TO auth_login/);
  assert.match(up, /GRANT UPDATE \(password, updated_at\) ON public\.users TO auth_login/);
  assert.doesNotMatch(up, /TO [^;]*desk_app/);
  assert.doesNotMatch(up, /TO PUBLIC/i);
});

test('row policies are company-scoped by app.company_id, not open', () => {
  const policy = (table) => `CREATE POLICY auth_login_credential_access ON public.${table}\n FOR ALL TO auth_login\n USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)\n WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);`;
  assert.ok(up.includes(policy('otp_verifications')), 'otp_verifications policy text');
  assert.ok(up.includes(policy('refresh_tokens')), 'refresh_tokens policy text');
  assert.doesNotMatch(up, /USING \(true\)/);
  assert.doesNotMatch(up, /WITH CHECK \(true\)/);
});

test('down file revokes database grants and policies while preserving the cluster-wide role', () => {
  for (const needle of [
    'DROP POLICY IF EXISTS auth_login_credential_access ON public.refresh_tokens',
    'DROP POLICY IF EXISTS auth_login_credential_access ON public.otp_verifications',
    'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.otp_verifications, public.refresh_tokens FROM auth_login',
    'REVOKE SELECT (id, email, password) ON public.users FROM auth_login',
    'REVOKE UPDATE (password, updated_at) ON public.users FROM auth_login',
  ]) assert.ok(down.includes(needle), `down missing: ${needle}`);
  assert.doesNotMatch(down, /DROP ROLE IF EXISTS auth_login/);
  assert.match(read('migrations/0074_auth_login_restricted_role.down.sql'), /PostgreSQL roles are cluster-wide/);
});

test('journal and runner preserve the ordered 0074 through 0087 migration sequence', () => {
  const entry = journal.entries.find((e) => e.tag === '0074_auth_login_restricted_role');
  assert.ok(entry && entry.idx === 74);
  const expected = [
    ['0074_auth_login_restricted_role', 74],
    ['0075_smart_task_quote_review', 75],
    ['0076_workforce_model_budget_pool', 76],
    ['0077_company_ai_monthly_budget', 77],
    ['0078_service_payment_methods', 78],
    ['0079_service_invoice_payment_evidence', 79],
    ['0080_staff_attendance', 80],
    ['0081_site_history', 81],
    ['0082_business_assets_fleet', 82],
    // Filename numbers and journal positions diverge after the unreleased 0083.
    ['0084_workforce_duty_item_claims', 83],
    ['0085_workforce_customer_email_outbox', 84],
    ['0086_booking_calendar_settings', 85],
    ['0087_autonomy_output_evidence', 86],
  ];
  for (const [tag, idx] of expected) {
    assert.equal(journal.entries.find((e) => e.tag === tag)?.idx, idx, `${tag} journal index`);
    assert.ok(runner.includes(`{ file: '${tag}.sql', required: true }`), `${tag} runner entry`);
  }
  const orderedTags = journal.entries.map((e) => e.tag);
  assert.deepEqual(orderedTags.slice(expected[0][1], expected[0][1] + expected.length), expected.map(([tag]) => tag));
});
