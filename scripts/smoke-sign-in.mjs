/**
 * Sign-in smoke test for a freshly migrated database (issue #696).
 *
 * /health answering 200 proves only that the server started. This proves a person can actually use it:
 *   1. Seed (or reset) one company, one user with a bcrypt password, and an owner membership, directly in
 *      the database at SMOKE_PG_URL. Nothing else is written.
 *   2. POST /api/auth/login with that email and password: must be 200 with an access token.
 *   3. GET /api/auth/companies with the token: must list the seeded company as active.
 *   4. GET /api/desk/clients with the token: a company-scoped request, must be 200.
 *
 * The password is random per run and never printed. Use only against a disposable database
 * (SMOKE_PG_DISPOSABLE=true is required).
 *
 * Usage: SMOKE_PG_DISPOSABLE=true SMOKE_PG_URL=postgres://... node scripts/smoke-sign-in.mjs http://127.0.0.1:5000
 * Exit 0 on success, 1 on any failed step, 2 on bad setup.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import pg from 'pg';

export const SMOKE_EMAIL = 'fresh-install-smoke@example.invalid';
export const SMOKE_COMPANY = 'Fresh install smoke company';

function fail(message, code = 1) {
  console.error(`SIGN-IN SMOKE FAILED: ${message}`);
  process.exit(code);
}

/** Creates or resets the smoke user, company and owner membership. Returns { userId, companyId }. */
export async function seedSmokeAccount(client, password) {
  const hash = await bcrypt.hash(password, 10);
  await client.query('BEGIN');
  try {
    const company = await client.query(
      `INSERT INTO companies (name) SELECT $1::text
         WHERE NOT EXISTS (SELECT 1 FROM companies WHERE name = $1::text)
       RETURNING id`,
      [SMOKE_COMPANY],
    );
    const companyId = company.rows[0]?.id
      ?? (await client.query('SELECT id FROM companies WHERE name = $1 ORDER BY created_at LIMIT 1', [SMOKE_COMPANY])).rows[0].id;
    const user = await client.query(
      `INSERT INTO users (email, password, name, role, is_active)
       VALUES ($1, $2, 'Fresh install smoke', 'user', true)
       ON CONFLICT (email) DO UPDATE SET password = EXCLUDED.password, is_active = true
       RETURNING id`,
      [SMOKE_EMAIL, hash],
    );
    const userId = user.rows[0].id;
    await client.query(
      `INSERT INTO user_company_memberships (user_id, company_id, role) VALUES ($1, $2, 'owner')
       ON CONFLICT (user_id, company_id) DO UPDATE SET role = 'owner'`,
      [userId, companyId],
    );
    await client.query('COMMIT');
    return { userId, companyId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function getJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

export async function runSignInSmoke(baseUrl, dbUrl, academy) {
  const password = randomBytes(18).toString('base64url');
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  let seeded;
  try {
    seeded = await seedSmokeAccount(client, password);
  } finally {
    await client.end();
  }

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: SMOKE_EMAIL, password }),
  });
  const loginBody = await getJson(login);
  if (login.status !== 200 || typeof loginBody.token !== 'string') {
    throw new Error(`POST /api/auth/login returned ${login.status}: ${JSON.stringify(loginBody).slice(0, 200)}`);
  }
  console.log('OK   POST /api/auth/login returned 200 with an access token');

  const auth = { authorization: `Bearer ${loginBody.token}` };
  const companies = await fetch(`${baseUrl}/api/auth/companies`, { headers: auth });
  const companiesBody = await getJson(companies);
  if (companies.status !== 200 || companiesBody.activeCompanyId !== seeded.companyId) {
    throw new Error(`GET /api/auth/companies returned ${companies.status}: ${JSON.stringify(companiesBody).slice(0, 200)}`);
  }
  console.log('OK   GET /api/auth/companies shows the seeded company as active');

  const clients = await fetch(`${baseUrl}/api/desk/clients`, { headers: auth });
  if (clients.status !== 200) {
    throw new Error(`GET /api/desk/clients returned ${clients.status}: ${JSON.stringify(await getJson(clients)).slice(0, 200)}`);
  }
  console.log('OK   GET /api/desk/clients (company-scoped) returned 200');

  if (academy) {
    const catalogue = await fetch(`${baseUrl}/api/academy/courses`, { headers: auth });
    const result = await getJson(catalogue);
    const courses = result?.data?.courses;
    if (catalogue.status !== 200 || result?.data?.publication !== academy.publication || !Array.isArray(courses) || courses.length !== 23 || new Set(courses.map(course => course.courseId)).size !== 23 || courses.some(course => academy.counts[course.courseId] !== course.lessonCount)) throw new Error('Academy mounted catalogue missing or wrong');
    const list = await fetch(`${baseUrl}/api/academy/courses/roof/lessons`, { headers: auth });
    const lessonResult = await getJson(list);
    const lessons = lessonResult?.data?.lessons;
    const held = Array.isArray(lessons) ? lessons.find(lesson => lesson.id === 'roof-cleaning-soft-washing-L11') : null;
    if (list.status !== 200 || lessonResult?.data?.publication !== academy.publication || lessonResult?.data?.courseId !== 'roof' || lessons?.length !== academy.counts.roof || held?.sourceReviewRequired !== true || held?.learningOutcomes?.length !== 0 || held?.prerequisites?.length !== 0) throw new Error('Academy mounted lesson list or awareness metadata wrong');
    const prereq = await fetch(`${baseUrl}/api/academy/courses/roof/prerequisites`, { headers: auth });
    if (prereq.status !== 403) throw new Error('Unassigned synthetic learner gained prerequisite access');
    const detail = await fetch(`${baseUrl}/api/academy/courses/roof/lessons/roof-cleaning-soft-washing-L11`, { headers: auth });
    if (detail.status !== 403) throw new Error('Unassigned synthetic learner gained lesson access');
    console.log('OK   Academy authenticated catalogue and held awareness metadata; unassigned access denied');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.SMOKE_PG_DISPOSABLE !== 'true') fail('requires SMOKE_PG_DISPOSABLE=true (never run against a persistent database)', 2);
  const dbUrl = process.env.SMOKE_PG_URL;
  const baseUrl = process.argv[2];
  if (!dbUrl || !baseUrl) fail('usage: SMOKE_PG_URL=... node scripts/smoke-sign-in.mjs <base-url>', 2);
  runSignInSmoke(baseUrl.replace(/\/$/, ''), dbUrl)
    .then(() => console.log('PASS sign-in smoke'))
    .catch((error) => fail(error.message));
}
