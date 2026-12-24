# Historical identity decision and migration reference

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native identity, PostgreSQL, six-stage cleaning lifecycle, 43 customer runtime roles and five commercial segments; no parallel app or identity. Historical source/compatibility details are not active instructions.

Native Titan Zero identity, membership and tenancy under #471 are authoritative. No Central or Logto login, separate control plane or legacy hostname. Preserve evidence and compatibility only. [Original note](https://github.com/Masterleeaus/Titan-Zero/blob/ac4d29ac59ecf444041ae74461dc956fa35ee12e/docs/working/NATIVE_AUTH_PLAN.md) contains prior investigation; use current #471 and #473 acceptance for any changes.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

> **Current scope:** [Titan Zero cleaning-business architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [MVP scope](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/MVP_SCOPE.md) govern all new work. One native application, tenant and runtime; cleaning vertical only. Independent Free local plugin, approved draft-only trials, paid Assistant/Team and Booking to Payment. Historical names, donor capabilities and old proposals below are reference material, not separate products, deployment targets or authority to expand scope. Preserve technical evidence and compatibility contracts.

**Historical planning reference.** Do not implement a separate identity, Control/Central, client, or deployment from this document. Native Titan Zero identity and tenant contracts are authoritative.

# Native login plan (issue #471)

Date: 14 December 2026. Status: plan for the owner to review. No login code is changed by this document.

Titan Central sign-in is being removed (#620 to #626). This plan covers what #471 still asks for so that
Supercharged's own login is complete.

## Where login stands today

Checked in the code on `main`:

- Email and password sign-up with an emailed code, login, logout and password reset by emailed code
  (`server/routes/auth-routes.ts`).
- A short access token plus a refresh cookie (`httpOnly`, `sameSite: strict`). Refresh tokens are stored as
  SHA-256 hashes and are rotated and revoked on use.
- `/api/auth/send-otp`, `verify-otp`, the password reset routes, `register` and `login` have a rate limiter.
- A `user_company_memberships` table exists (0017), so one user can belong to several companies.

Gaps found:

1. **One company per login.** The access token takes its company from `users.company_id`. The membership table
   is not used to pick or switch the active company.
2. **Emailed codes are weak.** They come from `Math.random()` and are stored in plain text in
   `otp_verifications`.
3. **No rate limit on `/api/auth/refresh`.**
4. **No invitations.** A company admin cannot invite someone by email to join with a role.
5. **No two-step login** (authenticator app codes).
6. **Auth secrets sit in business tables.** Password hashes are a column on `users`, and `refresh_tokens` and
   `otp_verifications` are ordinary tables the app's business role can read.

## The plan, in order

Each phase is one pull request, with its own tests and a rollback. None changes production settings or secrets.

### Phase 1: quick security fixes

- Make emailed codes with `crypto.randomInt`, store only a hash, and compare in constant time.
- Add a rate limiter to `/api/auth/refresh`.
- Tests: code is never stored in plain text, a wrong code fails, the limiter answers 429.

### Phase 2: several companies per user

- At login, the active company comes from the user's memberships. With one membership, it is chosen
  automatically. With several, the last one used is the default and the user can switch.
- New `POST /api/auth/switch-company` checks the membership on the server, then issues a new access token and
  refresh token for that company. The browser never sets the company itself.
- Refresh tokens already have a `company_id`; a refresh keeps the same company and fails if the membership was
  removed.
- Copy any `users.company_id` that has no membership row into `user_company_memberships` (additive migration).
- A company picker in the account menu, shown only when the user has more than one company.
- Tests: switching to a company you don't belong to fails; removing a membership ends access on the next refresh;
  data from company A is never returned while company B is active.

### Phase 3: invitations

- New `company_invitations` table: company, email, role, hashed single-use token, expiry (default 7 days),
  who invited, and status.
- Company admins invite, resend and cancel from Settings. The email links to a page that accepts the invite.
- An existing user who is signed in with the invited email joins the company. A new user signs up first, then
  joins. No account is ever linked by email alone without that sign-in.
- Tests: expired, used, cancelled and wrong-email invites all fail; an invite can only grant roles the inviter
  may grant.

### Phase 4: two-step login

- Optional authenticator-app codes (TOTP) for any user, with ten one-time recovery codes, stored hashed.
- Default: optional for everyone, and required for platform admins.
- Company admins can require it for their company later; that switch is planned but not built in this phase.
- Tests: login asks for the code when it is on, recovery codes work once, turning it off needs the password.

### Phase 5: locked-down auth schema

- New Postgres schema `auth` holding password hashes, refresh tokens, emailed codes, recovery codes and invite
  tokens. Only the login code's database role can read it; the business role (`desk_app`) cannot.
- Migrate by copying first, switching the code to read the new place, and dropping the old columns in a later
  migration once the switch has run cleanly. Each step has a down file.
- Tests: the business role cannot select from `auth`; login, refresh and reset work after the move.

### Phase 6: hardening and the full test list from #471

- Check cookie, CORS and CSRF rules on the login and refresh routes (the site allows cross-origin requests for the
  website widget, so login routes must not accept credentialed cross-origin calls).
- Internal service tokens for module-to-module calls (#194): short-lived, scoped, signed.
- Tests for sign-up, login, logout, rotation and revoke, recovery, two-step login, several companies, role
  changes, cross-company denial across routes, workers and websockets, cookies, CORS, CSRF and rate limits.

### Cutover and rollback

- Every phase keeps today's login working. Phase 5 is the only one that moves data, and it keeps the old copy
  until a later migration removes it.
- When a phase changes how sessions are issued (phases 2 and 5), existing sessions are signed out once, and users
  sign in again.

## Defaults chosen (the owner can change any of these)

- Order: the six phases above, in that order.
- Invites last 7 days.
- Two-step login is optional for users and required for platform admins.
- Accounts are never linked by matching email alone.
