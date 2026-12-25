/**
 * Tests for server/routes/company-invitations.ts (#471 phase 3) and checks that the routes,
 * migration and client use it as intended. No database, no email is sent.
 * Run: node --test --experimental-transform-types tests/routes/company-invitations.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acceptDecision, canManageInvitations, escapeHtml, hashInvitationToken, invitationExpiry, invitationUrl,
  inviteRefusal, issueInvitationToken, looksLikeInvitationToken, normaliseEmail, INVITATION_TTL_DAYS,
  roleInCompany,
  roleChangeRefusal,
} from '../../server/routes/company-invitations.ts';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const now = new Date('2026-12-14T10:00:00Z');

function invitation(overrides = {}) {
  const issued = issueInvitationToken();
  return {
    issued,
    row: { email: 'sam@example.com', tokenHash: issued.hash, expiresAt: invitationExpiry(now), acceptedAt: null, revokedAt: null, ...overrides },
  };
}

test('tokens are random 64-hex strings and only the hash is kept', () => {
  const a = issueInvitationToken();
  const b = issueInvitationToken();
  assert.ok(looksLikeInvitationToken(a.token));
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, hashInvitationToken(a.token));
  assert.notEqual(a.hash, a.token);
  assert.ok(!a.hash.includes(a.token));
});

test('invitations last 7 days by default', () => {
  assert.equal(INVITATION_TTL_DAYS, 7);
  assert.equal(invitationExpiry(now).getTime() - now.getTime(), 7 * 24 * 60 * 60 * 1000);
});

test('emails are trimmed, lower-cased and checked', () => {
  assert.equal(normaliseEmail('  Sam@Example.COM '), 'sam@example.com');
  for (const bad of ['', 'nope', 'a@b', null, 5, 'a b@c.com']) assert.equal(normaliseEmail(bad), null);
});

test('owners invite admins or members; admins invite members; members invite nobody', () => {
  assert.equal(inviteRefusal('owner', 'admin'), null);
  assert.equal(inviteRefusal('owner', 'member'), null);
  assert.equal(inviteRefusal('admin', 'member'), null);
  assert.ok(inviteRefusal('admin', 'admin'));
  assert.ok(inviteRefusal('member', 'member'));
  assert.ok(inviteRefusal(null, 'member'));
  assert.ok(inviteRefusal('owner', 'owner'), 'nobody is invited as owner');
  assert.ok(inviteRefusal('owner', 'superuser'));
  assert.equal(canManageInvitations('owner'), true);
  assert.equal(canManageInvitations('admin'), true);
  assert.equal(canManageInvitations('member'), false);
  assert.equal(canManageInvitations(null), false);
});

test('the right person with the right link can accept', () => {
  const { issued, row } = invitation();
  assert.deepEqual(acceptDecision({ invitation: row, presentedToken: issued.token, userEmail: 'SAM@example.com', now }), { ok: true });
});

test('a different signed-in email cannot accept, even with the link', () => {
  const { issued, row } = invitation();
  const d = acceptDecision({ invitation: row, presentedToken: issued.token, userEmail: 'other@example.com', now });
  assert.equal(d.ok, false);
  assert.equal(d.code, 'INVITATION_EMAIL_MISMATCH');
  assert.equal(d.status, 403);
});

test('an invitation works once', () => {
  const { issued, row } = invitation({ acceptedAt: now });
  assert.equal(acceptDecision({ invitation: row, presentedToken: issued.token, userEmail: 'sam@example.com', now }).code, 'INVITATION_USED');
});

test('a cancelled invitation cannot be used', () => {
  const { issued, row } = invitation({ revokedAt: now });
  assert.equal(acceptDecision({ invitation: row, presentedToken: issued.token, userEmail: 'sam@example.com', now }).code, 'INVITATION_REVOKED');
});

test('an expired invitation cannot be used', () => {
  const { issued, row } = invitation({ expiresAt: new Date(now.getTime() - 1) });
  assert.equal(acceptDecision({ invitation: row, presentedToken: issued.token, userEmail: 'sam@example.com', now }).code, 'INVITATION_EXPIRED');
});

test('a wrong, malformed or missing token is refused', () => {
  const { row } = invitation();
  assert.equal(acceptDecision({ invitation: row, presentedToken: 'f'.repeat(64), userEmail: 'sam@example.com', now }).code, 'INVITATION_NOT_FOUND');
  for (const t of [undefined, null, '', 'abc', 'G'.repeat(64)]) {
    assert.equal(acceptDecision({ invitation: row, presentedToken: t, userEmail: 'sam@example.com', now }).code, 'INVALID_INVITATION');
  }
  assert.equal(acceptDecision({ invitation: null, presentedToken: 'a'.repeat(64), userEmail: 'sam@example.com', now }).code, 'INVITATION_NOT_FOUND');
});

test('email content is escaped and the link has one shape', () => {
  assert.equal(escapeHtml('<b>"A&B\'</b>'), '&lt;b&gt;&quot;A&amp;B&#39;&lt;/b&gt;');
  assert.equal(invitationUrl('https://titanzero.pro/', 'ab'), 'https://titanzero.pro/invite/ab');
  assert.equal(invitationUrl('', 'ab'), '/invite/ab');
});

test('routes: every invitation route needs a signed-in user, and there is no public one', () => {
  const src = read('server/routes/company-invitation-routes.ts');
  const routes = [...src.matchAll(/router\.(get|post|delete)\("([^"]+)",\s*([^,]+),/g)].map((m) => ({ method: m[1], path: m[2], first: m[3].trim() }));
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path}`).sort(), [
    'delete /api/company/invitations/:id', 'get /api/company/invitations', 'post /api/company/invitations', 'post /api/invitations/accept',
  ]);
  for (const r of routes) assert.equal(r.first, 'authenticateToken', `${r.method} ${r.path}`);
  assert.match(src, /token_hash = \$\{hashInvitationToken\(token\)\}/);
  assert.ok(!/token_hash\s*=\s*\$\{token\}/.test(src), 'raw token must never be stored or queried');
  assert.match(src, /user\.isActive !== true \|\| user\.isDeleted !== false/);
  assert.match(src, /outcome\.status === "actor_unavailable"/);
  assert.match(src, /acceptInvitationAtomically\(client, \{ invitationId: invitation\.id, userId: user\.id, email: user\.email \}\)/);
  assert.ok(!/UPDATE company_invitations/.test(src), 'invitation writes live in the company-scoped store, not the route');
  assert.ok(!/INSERT INTO company_invitations/.test(src), 'invitation writes live in the company-scoped store, not the route');
  assert.match(src, /createInvitation\(client, \{ companyId: manager\.companyId,/);
  assert.match(src, /listOpenInvitations\(client, manager\.companyId\)/);
  assert.match(src, /cancelInvitation\(client, \{ companyId: manager\.companyId, invitationId: id \}\)/);
  assert.match(src, /canManageInvitations\(role\)/);
  assert.match(src, /inviteRefusal\(manager\.role, role\)/);
  assert.match(read('server/routes/auth-company-routes.ts'), /registerCompanyInvitationRoutes\(router, ctx\);/);
});

test('migration 0041: roles, single-use hashed invitations, one open invite per email', () => {
  const sql = read('migrations/0041_company_invitations.sql');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS role varchar\(16\)/);
  assert.match(sql, /CHECK \(role IN \('owner', 'admin', 'member'\)\)/);
  assert.match(sql, /UPDATE user_company_memberships SET role = 'member' WHERE role IS NULL;/);
  assert.ok(!/SET role = 'owner'/.test(sql), 'no owner is inferred from a membership row');
  assert.match(sql, /token_hash\s+text NOT NULL UNIQUE/);
  assert.match(sql, /WHERE accepted_at IS NULL AND revoked_at IS NULL/);
  assert.ok(!/\btoken\s+text\b/.test(sql), 'no column holds the raw token');
  assert.match(read('migrations/0041_company_invitations.down.sql'), /DROP TABLE IF EXISTS company_invitations/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS company_role_changes \(/);
  assert.match(sql, /REVOKE ALL ON company_role_changes FROM PUBLIC;/);
  const down = read('migrations/0041_company_invitations.down.sql');
  assert.ok(!/DROP TABLE IF EXISTS company_role_changes/.test(down), 'rollback keeps the role-change record');
  assert.ok(!/DROP COLUMN/.test(down), 'rollback keeps the role column');
  assert.match(read('scripts/run-safe-migration.mjs'), /\{ file: '0041_company_invitations\.sql', required: true \}/);
  const journal = JSON.parse(read('migrations/meta/_journal.json'));
  journal.entries.forEach((e, i) => assert.equal(e.idx, i));
  assert.ok(journal.entries.some((e) => e.tag === '0041_company_invitations'));
});

test('client: accept page, invite card and the login return path are wired', () => {
  const app = read('client/src/App.tsx');
  assert.equal((app.match(/<Route path="\/invite\/:token" component=\{AcceptInvitation\} \/>/g) || []).length, 3);
  assert.match(read('client/src/pages/Settings.tsx'), /<TeamInvitations \/>/);
  const login = read('client/src/pages/LoginPage.tsx');
  assert.equal((login.match(/const redirectPath = pendingInviteRedirect\(\) \?\? roleRedirect;/g) || []).length, 2);
  assert.match(login, /\/\^\[0-9a-f\]\{64\}\$\/\.test\(token\)/);
});

test('one user can own one company and only be a member of another; rights follow the active company', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  // Both rows start as member after migration 0041; a platform admin then names the user owner of A only.
  const memberships = [
    { companyId: A, role: 'owner' },
    { companyId: B, role: 'member' },
  ];
  assert.equal(roleInCompany(memberships, A), 'owner');
  assert.equal(roleInCompany(memberships, B), 'member');
  assert.equal(roleInCompany(memberships, '33333333-3333-4333-8333-333333333333'), null);
  assert.equal(canManageInvitations(roleInCompany(memberships, A)), true);
  assert.equal(canManageInvitations(roleInCompany(memberships, B)), false);
  assert.equal(inviteRefusal(roleInCompany(memberships, A), 'admin'), null);
  assert.ok(inviteRefusal(roleInCompany(memberships, B), 'member'), 'owning A gives no rights in B');
  assert.equal(roleInCompany([{ companyId: A, role: 'superuser' }], A), null);
});

test('only a platform admin can set a company role, and only to owner, admin or member', () => {
  assert.equal(roleChangeRefusal('admin', 'owner'), null);
  assert.equal(roleChangeRefusal('admin', 'member'), null);
  assert.ok(roleChangeRefusal('user', 'owner'));
  assert.ok(roleChangeRefusal(undefined, 'owner'));
  assert.ok(roleChangeRefusal('admin', 'superuser'));
  const src = read('server/routes/company-invitation-routes.ts');
  assert.match(src, /"\/api\/admin\/companies\/:companyId\/members\/:userId\/role",\s*authenticateToken,\s*requireRole\("admin"\)/);
  assert.match(src, /setCompanyRoleAudited\(client, \{ actorUserId: req\.userId!, companyId, targetUserId: userId, newRole: req\.body\.role \}\)/);
  assert.match(src, /code: "LAST_OWNER"/);
  assert.match(src, /"\/api\/admin\/companies\/:companyId\/transfer-ownership",\s*authenticateToken,\s*requireRole\("admin"\)/);
  assert.match(src, /transferCompanyOwnership\(client, \{/);
  assert.ok(!/UPDATE user_company_memberships SET role/.test(src), 'the role change lives in the transactional store, not the route');
  assert.ok(!/INSERT INTO user_company_memberships[^`]*\$\{req\.body\.role\}/.test(src), 'the admin route never creates a membership');
});
