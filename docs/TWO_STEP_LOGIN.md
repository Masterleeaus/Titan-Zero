# Two-step login: policy, recovery and break-glass

Issue #471 phase 4, PR #638. Code: `server/routes/two-step.ts` (rules), `server/routes/two-step-flow.ts`
(every decision the routes make), `server/routes/two-step-store.ts` (SQL), `server/routes/two-step-routes.ts`
(thin HTTP wrappers), migration `0042_user_two_step.sql`.

## Who needs it

- **Ordinary users**: optional. They turn it on under their account settings. Once it is on, they are asked
  for a code at every sign-in.
- **Platform admins** (`users.role = 'admin'`): required. After a correct password an admin gets no session
  until they enter a code, or, the first time, finish setting up an authenticator app.

## What happens at sign-in

1. The password is checked as before (rate limits, lock-out and suspension unchanged).
2. A user who needs no second step gets a session at once.
3. Otherwise the response carries `twoStepRequired: true`, a `mode` (`verify` or `enrol`) and a challenge
   token. It carries no access or refresh token. The challenge token is stored only as a hash, lasts
   5 minutes, allows 5 tries and works once.
4. `POST /api/auth/two-step/verify` takes the challenge token and a 6-digit authenticator code or a backup
   code. `POST /api/auth/two-step/enrol/start` and `/enrol/finish` set up the app for an admin who has none.
5. Just before the session is issued the user is read again. A user who was suspended or removed after the
   password step gets no session.

Authenticator codes are accepted for the current 30-second step or one either side, and never for a step at
or before the last one used, so one code cannot sign in twice.

## Refresh

`POST /api/auth/refresh` asks the same policy. An admin who has not finished two-step cannot refresh into a
new access token: the refresh token is revoked and the response is 401 `TWO_STEP_REQUIRED`. Access tokens
last 15 minutes, so when this ships, an admin session made before two-step existed ends within 15 minutes
and the admin signs in again and enrols. Ordinary users are not affected.

## Backup codes

Ten single-use codes are shown once, when two-step is turned on, and again only when the user asks for a new
set (which needs a current authenticator code and cancels the old set). Only SHA-256 hashes are stored. The
status endpoint reports how many are left, never the codes. Each use is written to the audit log
(`user.two_step_backup_code_used`).

## The encryption key

Authenticator secrets are encrypted with `CREDENTIAL_ENCRYPTION_KEY` (the same key as other stored
credentials, `server/utils/credential-crypto.ts`).

- **Key missing or malformed at sign-in, admin without two-step**: sign-in **fails closed**. The response is 403
  `TWO_STEP_UNAVAILABLE`, an error is logged and `user.two_step_admin_closed` is written to the audit log.
- **Key missing or changed, user with two-step on**: authenticator codes cannot be checked. The response is
  503 `TWO_STEP_CODES_UNAVAILABLE` ("use a backup code") and an error is logged. **Backup codes still work**,
  because they are hashes and need no key.
- **Ordinary users without two-step** sign in as normal whether or not the key is set.

The key is **canonical standard Base64 of exactly 32 bytes** (44 characters including the trailing
padding). A 64-character hexadecimal key, unpadded Base64, whitespace, or URL-safe Base64 is not accepted.
A well-formed key is not necessarily the original key: a changed but valid key cannot decrypt existing records.
A pending authenticator setup that cannot be decrypted returns 503 `TWO_STEP_SETUP_UNAVAILABLE`; account setup
remains inactive and no session is issued. Restore the original key before attempting recovery.

### Read-only process check after a manual PM2 installation

Find the actual Node listener, not the PM2 or npm wrapper (`ss -ltnp 'sport = :5000'` on the usual deployment).
Set `PID` to that numeric listener PID. Run as the operator with read permission to that process.
Never paste process environment output, a key, fingerprint, or response containing an authenticator secret or
backup code into chat/logs. The following prints classifications only, with no key values. It uses the same
dotenv parser as the installed app and compares the inherited launch value to its current dotenv file.

```sh
PID=<actual-node-listener-pid>
NODE="$(readlink -f "/proc/$PID/exe")"
"$NODE" - "$PID" <<'NODE'
const fs = require('fs'), path = require('path');
const pid = process.argv[2], cwd = fs.readlinkSync('/proc/' + pid + '/cwd');
const env = Object.fromEntries(fs.readFileSync('/proc/' + pid + '/environ', 'utf8')
  .split('\0').filter(s => s.includes('=')).map(s => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
const key = 'CREDENTIAL_ENCRYPTION_KEY';
const classify = v => !v ? 'missing' : Buffer.from(v, 'base64').length === 32 &&
  Buffer.from(v, 'base64').toString('base64') === v ? 'valid' : 'malformed';
let file = {}, readable = true;
try {
  file = require(path.join(cwd, 'node_modules/dotenv')).parse(
    fs.readFileSync(path.resolve(cwd, env.DOTENV_CONFIG_PATH || '.env')));
} catch { readable = false; }
console.log('Inherited launch key:', classify(env[key]));
console.log('Current dotenv key:', readable ? classify(file[key]) : 'file unavailable');
console.log('Values match:', readable && env[key] && file[key] ? (env[key] === file[key] ? 'yes' : 'no') : 'not comparable');
console.log('Dotenv override option:', env.DOTENV_CONFIG_OVERRIDE ? 'set' : 'unset');
NODE
```

This is not a direct dump of the JavaScript process's current environment: `/proc/PID/environ` reflects launch
environment, while dotenv is loaded inside the app. By default an inherited value (even malformed) takes precedence
over a dotenv file; the override option, custom dotenv path, encrypted dotenv configuration, or process-manager
arguments can change this. On a corrected build, the startup warning distinguishes a missing/malformed effective key.

A valid key must be restored from the original securely retained deployment configuration, **never silently replaced**.
Before restarting, confirm the actual service account, process name, working directory and PM2 configuration. For the
usual manual installation, after confirming these match and correcting the inherited PM2 environment if necessary, the
operator can reload from the application directory as the same service account:

```sh
runuser -u admin -- bash -lc 'cd /home/admin/apps/titan-zero && pm2 restart agentlabs --update-env'
```

Reloading does not itself repair a malformed/stale inherited value. Retest a new admin sign-in; a successful first step
returns a challenge, not an access token, until authenticator enrolment/verification finishes. The protected app expects
the resulting token, not the challenge. A 401 on `/api/auth/me` without a fresh access token is expected; a 200 proves
the identity route worked but does not prove that the app bundle can render. Check browser/client errors independently.

Rotating the key without re-encrypting `user_two_step.secret_encrypted` breaks every authenticator app. Plan
a rotation as: users sign in with backup codes, or an operator resets them (below) so they enrol again.

## Break-glass for admins

If the key is lost and no admin can sign in, set

```
TWO_STEP_ADMIN_BREAK_GLASS_UNTIL=2026-12-15T09:00:00Z
```

to an ISO time **in the future and at most 24 hours ahead**. Until that time, an admin who has no working
two-step **and** the key is missing is let in with a password alone. Each such sign-in writes
`user.two_step_break_glass` to the audit log with the user's id, and a warning to the server log. A value in the past, more than
24 hours ahead, or not a valid time is ignored.

Break-glass does nothing while the key is present: admins then have to enrol as normal. It does not skip the
code for an admin who already has two-step on. Remove the setting as soon as the key is back.

## Resetting one user's two-step (lost phone, no backup codes)

An operator with database access, after checking the person's identity by another route:

```sql
BEGIN;
DELETE FROM two_step_challenges         WHERE user_id = '<user id>';
DELETE FROM user_two_step_backup_codes  WHERE user_id = '<user id>';
DELETE FROM user_two_step               WHERE user_id = '<user id>';
COMMIT;
```

An ordinary user then signs in with a password alone and can turn two-step on again. An admin is asked to
enrol at their next sign-in. Note the reset in your own records; this path is not written to the audit log.

## Turning it off

A user can turn two-step off with their password and a current code or backup code. Turning it off is
refused for platform admins.
