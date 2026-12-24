/** Native tenant-scoped learner authority for the published Academy (#631).
 * Actor identity comes from the authenticated server, never tool arguments.
 * Learning progress is not a workforce credential and cannot grant job eligibility.
 */
import { withTenant, isCompanyId, type TenantPool, type TenantQueryClient } from "../../../infrastructure/database/tenant-context.ts";
import { SERVICE_GROUP_SLUGS } from "../ingest/loader.ts";
import type { EnrolmentRecord, EnrolmentStatus, LearnerContext, OpenAssessment, TierMap } from "../knowledge/types.ts";
import type { LearnerScope } from "./search-port.ts";

const digestRule = /^[a-f0-9]{64}$/;
const courseRule = /^[a-z][a-z0-9_-]{0,63}$/;
const roles = new Set(["owner", "admin", "member"]);
interface EnrolmentRow { course_id: string; vertical_id: string; status: EnrolmentStatus }
interface MetadataRow { revision_id: string; lesson_id: string; course_id: string; vertical_id: string; has_check: boolean }
interface ProgressRow { revision_id: string; best_verified_score: number | null }
interface AssessmentRow { revision_id: string; kind: OpenAssessment["kind"] }
export interface NativeLearnerContextOptions {
  pool: TenantPool;
  manifestSha256: string;
  /** Trusted, version-matched Academy tier map. Never infer prerequisites from arbitrary client input. */
  tiers: TierMap;
  /** Optional server-selected vertical; ambiguous multi-vertical users otherwise fail closed. */
  verticalId?: string;
}
function validateDigest(digest: string): void {
  if (!digestRule.test(digest)) throw new TypeError("Invalid published Academy digest");
}
const validUser = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 255;
async function activeRole(client: TenantQueryClient, companyId: string, userId: string): Promise<string | null> {
  const { rows } = await client.query<{ role: string | null }>("SELECT public.business_actor_role($1::uuid,$2) AS role", [companyId, userId]);
  const role = rows.length === 1 ? rows[0].role : null;
  return role && roles.has(role) ? role : null;
}
async function enrolments(client: TenantQueryClient, companyId: string, userId: string): Promise<EnrolmentRow[]> {
  return (await client.query<EnrolmentRow>(
    "SELECT course_id,vertical_id,status FROM public.academy_enrolments WHERE company_id=$1::uuid AND learner_id=$2 ORDER BY course_id",
    [companyId, userId])).rows;
}

/** Returns null when membership, enrolment, package placement or vertical scope
 * cannot be established. Scores are tied to exact current lesson revisions.
 * A live assessment blocks retrieval across all courses even on another page.
 */
export function createPgLearnerContextProvider(options: NativeLearnerContextOptions) {
  validateDigest(options.manifestSha256);
  // Freeze a copy of trusted deployment configuration, not user-submitted state.
  const tiers = structuredClone(options.tiers);
  const digest = options.manifestSha256;
  const selectedVertical = options.verticalId;
  return async function getLearnerContext(scope: LearnerScope): Promise<LearnerContext | null> {
    if (!isCompanyId(scope.companyId) || !validUser(scope.userId)) return null;
    const { companyId, userId } = scope;
    return withTenant(options.pool, companyId, async client => {
      if (!await activeRole(client, companyId, userId)) return null;
      const enrolled = await enrolments(client, companyId, userId);
      const active = enrolled.filter(row => row.status === "ACTIVE");
      if (!active.length) return null;
      const metadata = (await client.query<MetadataRow>(
        "SELECT * FROM public.academy_revision_metadata($1)", [digest])).rows;
      if (!metadata.length) return null;
      const courseVerticals = new Map<string, Set<string>>();
      const lessonByRevision = new Map<string, string>();
      const checked = new Set<string>();
      for (const row of metadata) {
        const verticals = courseVerticals.get(row.course_id) ?? new Set<string>();
        verticals.add(row.vertical_id); courseVerticals.set(row.course_id, verticals);
        const existing = lessonByRevision.get(row.revision_id);
        if (existing !== undefined && existing !== row.lesson_id) return null;
        lessonByRevision.set(row.revision_id, row.lesson_id);
        if (row.has_check) checked.add(row.lesson_id);
      }
      const eligible = active.filter(row => {
        const verticals = courseVerticals.get(row.course_id);
        const group = tiers.courseGroup[row.course_id];
        return verticals?.size === 1 && verticals.has(row.vertical_id)
          && typeof group === "string" && SERVICE_GROUP_SLUGS[group] === row.vertical_id
          && Object.hasOwn(tiers.groupLessons, group) && Object.hasOwn(tiers.courseLessons, row.course_id);
      });
      const verticals = [...new Set(eligible.map(row => row.vertical_id))];
      const verticalId = selectedVertical ?? (verticals.length === 1 ? verticals[0] : undefined);
      if (!verticalId || !verticals.includes(verticalId)) return null;
      const groups = [...new Set(eligible.filter(row => row.vertical_id === verticalId).map(row => tiers.courseGroup[row.course_id]))];
      if (groups.length !== 1) return null;
      const progress = (await client.query<ProgressRow>(
        "SELECT revision_id,best_verified_score FROM public.academy_learner_progress WHERE company_id=$1::uuid AND learner_id=$2",
        [companyId, userId])).rows;
      const bestScores: Record<string, number> = Object.create(null);
      for (const row of progress) {
        const id = lessonByRevision.get(row.revision_id);
        const score = row.best_verified_score;
        if (id && checked.has(id) && typeof score === "number" && Number.isInteger(score) && score >= 0 && score <= 100) {
          bestScores[id] = Math.max(bestScores[id] ?? 0, score);
        }
      }
      const sessions = (await client.query<AssessmentRow>(
        "SELECT revision_id,kind FROM public.academy_assessment_sessions WHERE company_id=$1::uuid AND learner_id=$2 AND status='in_progress'",
        [companyId, userId])).rows;
      const openAssessments: OpenAssessment[] = sessions.map(row => ({
        kind: row.kind, status: "in_progress", learnerId: userId, companyId,
        revisionId: row.revision_id, lessonId: lessonByRevision.get(row.revision_id) ?? row.revision_id,
      }));
      const records: EnrolmentRecord[] = eligible.map(row => ({ courseId: row.course_id, companyId, status: row.status }));
      return {
        companyId, learnerId: userId, enrolments: records,
        checkedLessonIds: [...checked], bestScores, verticalId,
        roleScope: { group: groups[0], tiers: structuredClone(tiers) },
        openAssessments, clientPage: { kind: sessions.length ? "assessment" : "other" },
      };
    }, { appRole: "desk_app" });
  };
}

/** Trusted manager assignment. The SQL function independently rechecks actor and
 * learner membership and published placement; no direct table write is granted.
 */
export async function assignPublishedCourse(pool: TenantPool, input: {
  companyId: string; actorId: string; learnerId: string; courseId: string; manifestSha256: string;
}): Promise<boolean> {
  if (!isCompanyId(input.companyId) || !validUser(input.actorId) || !validUser(input.learnerId)
    || typeof input.courseId !== "string" || !courseRule.test(input.courseId) || input.courseId === "handyman") throw new TypeError("Invalid Academy assignment");
  validateDigest(input.manifestSha256);
  return withTenant(pool, input.companyId, async client => {
    const result = await client.query<{ assigned: boolean }>(
      "SELECT public.academy_assign_course($1::uuid,$2,$3,$4,$5) AS assigned",
      [input.companyId, input.actorId, input.learnerId, input.manifestSha256, input.courseId]);
    return result.rows.length === 1 && result.rows[0].assigned === true;
  }, { appRole: "desk_app" });
}
