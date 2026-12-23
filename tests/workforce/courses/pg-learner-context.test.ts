import assert from "node:assert/strict";
import { test } from "node:test";
import type { TenantPool, TenantQueryClient } from "../../../server/infrastructure/database/tenant-context.ts";
import { assignPublishedCourse, createPgLearnerContextProvider } from "../../../server/workforce/courses/store/pg-learner-context.ts";
import { guardAssessmentPage, unlockedLessonIds } from "../../../server/workforce/courses/knowledge/policy.ts";
import type { TierMap } from "../../../server/workforce/courses/knowledge/types.ts";

const companyId = "11111111-1111-1111-1111-111111111111";
const userId = "learner-one";
const manifestSha256 = "a".repeat(64);
const tiers: TierMap = {
  base: ["BASE"], groupLessons: { "Cleaning & Hygiene": [], Aquatic: [] },
  courseLessons: { residential: ["SPECIAL"], pool: ["POOL"] },
  courseGroup: { residential: "Cleaning & Hygiene", pool: "Aquatic" }, courseFields: {},
};
const residential = { course_id: "residential", vertical_id: "cleaning-and-hygiene", status: "ACTIVE" };
const poolCourse = { course_id: "pool", vertical_id: "aquatic", status: "ACTIVE" };
function fakeDb(opts: {
  role?: string | null; enrolments?: typeof residential[];
  scoreRevision?: string; open?: boolean; assigned?: boolean;
} = {}) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client: TenantQueryClient = {
    async query<R>(sql: string, values: unknown[] = []) {
      calls.push({ sql, values });
      let rows: unknown[] = [];
      if (sql.includes("business_actor_role")) rows = [{ role: opts.role === undefined ? "member" : opts.role }];
      else if (sql.includes("FROM public.academy_enrolments")) rows = opts.enrolments ?? [residential];
      else if (sql.includes("academy_revision_metadata")) rows = [
        { revision_id: "BASE-new", lesson_id: "BASE", course_id: "residential", vertical_id: "cleaning-and-hygiene", has_check: true },
        { revision_id: "SPECIAL-new", lesson_id: "SPECIAL", course_id: "residential", vertical_id: "cleaning-and-hygiene", has_check: true },
        { revision_id: "POOL-new", lesson_id: "POOL", course_id: "pool", vertical_id: "aquatic", has_check: true },
      ];
      else if (sql.includes("FROM public.academy_learner_progress")) rows = [{ revision_id: opts.scoreRevision ?? "BASE-new", best_verified_score: 95 }];
      else if (sql.includes("FROM public.academy_assessment_sessions")) rows = opts.open ? [{ revision_id: "old-revision", kind: "practical" }] : [];
      else if (sql.includes("academy_assign_course")) rows = [{ assigned: opts.assigned ?? true }];
      return { rows: rows as R[] };
    },
    release() {},
  };
  const pool: TenantPool = { async connect() { return client; } };
  return { pool, calls };
}
const scope = { companyId, userId };
test("current membership and active enrolment produce a scoped context and exact revision score", async () => {
  const db = fakeDb();
  const get = createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers });
  const ctx = await get(scope);
  assert.ok(ctx);
  assert.equal(ctx.companyId, companyId);
  assert.equal(ctx.verticalId, "cleaning-and-hygiene");
  assert.deepEqual(unlockedLessonIds(ctx, ctx.roleScope), ["BASE", "SPECIAL"]);
  assert.equal(db.calls[0].sql, "BEGIN");
  assert.equal(db.calls[1].sql, 'SET LOCAL ROLE "desk_app"');
  assert.deepEqual(db.calls[2].values, ["app.company_id", companyId]);
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
});
test("revoked membership is denied before reading any enrolment or progress", async () => {
  const db = fakeDb({ role: null });
  assert.equal(await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers })(scope), null);
  assert.equal(db.calls.some(c => c.sql.includes("academy_enrolments")), false);
});
test("cancelled enrolment does not permit course knowledge", async () => {
  const db = fakeDb({ enrolments: [{ ...residential, status: "CANCELLED" }] });
  assert.equal(await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers })(scope), null);
});
test("a prior revision's score does not unlock the current lesson tier", async () => {
  const db = fakeDb({ scoreRevision: "BASE-old" });
  const ctx = await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers })(scope);
  assert.ok(ctx);
  assert.deepEqual(unlockedLessonIds(ctx, ctx.roleScope), ["BASE"]);
});
test("server-confirmed open assessment blocks assistance regardless of client page", async () => {
  const db = fakeDb({ open: true });
  const ctx = await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers })(scope);
  assert.ok(ctx);
  assert.equal(guardAssessmentPage(ctx).allowed, false);
});
test("multi-vertical scope requires an explicit server selection", async () => {
  const db = fakeDb({ enrolments: [residential, poolCourse] });
  assert.equal(await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers })(scope), null);
  const ctx = await createPgLearnerContextProvider({ pool: db.pool, manifestSha256, tiers, verticalId: "aquatic" })(scope);
  assert.equal(ctx?.verticalId, "aquatic");
});
test("manager assignment delegates to guarded SQL and cannot assign handyman", async () => {
  const db = fakeDb();
  const input = { companyId, actorId: "owner-one", learnerId: userId, courseId: "residential", manifestSha256 };
  assert.equal(await assignPublishedCourse(db.pool, input), true);
  assert.deepEqual(db.calls.find(c => c.sql.includes("academy_assign_course"))?.values, [companyId, "owner-one", userId, manifestSha256, "residential"]);
  await assert.rejects(assignPublishedCourse(db.pool, { ...input, courseId: "handyman" }), /Invalid Academy assignment/);
});
