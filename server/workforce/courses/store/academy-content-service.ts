/** Mount and serve the owner-approved shared Academy catalogue (#631).
 * Publication data is global content, not tenant or learner records. Progress,
 * enrolment and competency are separate authorities and are not inferred here.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
import type { KnowledgeSearchPort } from "../../runtime/knowledge-retrieval.ts";
import type { LearnerContext, LessonRevision, TierMap } from "../knowledge/types.ts";
import { createCourseKnowledgeSearchPort, type LearnerScope } from "./search-port.ts";
import { createPgLearnerContextProvider, assignPublishedCourse } from "./pg-learner-context.ts";
import { pool as appPool } from "../../../db.ts";
import { OWNER_APPROVED_CURRICULUM_MANIFEST } from "./ported-package-reader.ts";
import { createPublishedRevisionReader, persistPublishedPackage } from "./pg-publication-store.ts";

export interface AcademyCourseSummary {
  courseId: string;
  title: string;
  sourceGroup: string;
  lessonCount: number;
  verticalIds: string[];
}
export interface MountedAcademyContent {
  manifestSha256: string;
  sourceCommit: string;
  importedAt: string;
  courses: AcademyCourseSummary[];
  reader: ReturnType<typeof createPublishedRevisionReader>;
  knowledgeSearch: KnowledgeSearchPort;
  learnerContext(scope: LearnerScope, courseId: string): Promise<LearnerContext | null>;
  assignCourse(input: { companyId: string; actorId: string; learnerId: string; courseId: string }): Promise<boolean>;
}

let mounted: MountedAcademyContent | null = null;
let mounting: Promise<MountedAcademyContent> | null = null;

/** Exact published placements define per-track learning tiers. A learner should
 * not need to pass unrelated specialist courses to unlock their assigned track.
 * Unknown lesson layers stay in the most restricted tier.
 */
export function buildTrackTierMap(course: AcademyCourseSummary, revisions: readonly LessonRevision[]): TierMap {
  const base = new Set<string>(), group = new Set<string>(), specialised = new Set<string>();
  for (const revision of revisions) {
    if (!revision.courses.some(pin => pin.courseId === course.courseId)) continue;
    const body = revision.body as { layer?: unknown } | null;
    if (body?.layer === "base") base.add(revision.lessonId);
    else if (body?.layer === "group") group.add(revision.lessonId);
    else specialised.add(revision.lessonId);
  }
  return {
    base: [...base].sort(), groupLessons: { [course.sourceGroup]: [...group].sort() },
    courseLessons: { [course.courseId]: [...specialised].sort() },
    courseGroup: { [course.courseId]: course.sourceGroup }, courseFields: {},
  };
}

/** Idempotently validate and persist the complete staged learner-safe cohort before serving it. */
export function mountAcademyContent(options: {
  pool?: TenantPool;
  repositoryRoot?: string;
  manifestSha256?: string;
} = {}): Promise<MountedAcademyContent> {
  if (mounted) return Promise.resolve(mounted);
  if (mounting) return mounting;
  mounting = (async () => {
    const root = resolve(options.repositoryRoot ?? process.cwd());
    const manifestPath = resolve(root, OWNER_APPROVED_CURRICULUM_MANIFEST);
    const manifestBytes = readFileSync(manifestPath);
    const digest = options.manifestSha256 ?? process.env.TITAN_ACADEMY_MANIFEST_SHA256;
    if (!digest) throw new Error("Trusted Academy release manifest digest is required");
    if (!/^[a-f0-9]{64}$/.test(digest) || createHash("sha256").update(manifestBytes).digest("hex") !== digest) {
      throw new Error("Academy manifest digest does not match the deployed package");
    }
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
      courseCatalog?: Array<{ courseId?: unknown; title?: unknown; sourceGroup?: unknown }>;
    };
    if (!Array.isArray(manifest.courseCatalog)) throw new Error("Academy course catalogue is missing");
    const publicationPool = options.pool ?? appPool;
    const receipt = await persistPublishedPackage(publicationPool, root, digest);
    const reader = createPublishedRevisionReader(publicationPool, digest);
    const courses: AcademyCourseSummary[] = [];
    const providers = new Map<string, ReturnType<typeof createPgLearnerContextProvider>>();
    const searches: KnowledgeSearchPort[] = [];
    for (const item of manifest.courseCatalog) {
      if (typeof item.courseId !== "string" || typeof item.title !== "string" || typeof item.sourceGroup !== "string") {
        throw new Error("Academy course catalogue entry is invalid");
      }
      const revisions = await reader.listPinnedToCourse(item.courseId);
      const verticalIds = [...new Set(revisions.flatMap((revision) => revision.courses
        .filter((pin) => pin.courseId === item.courseId).map((pin) => pin.verticalId)))].sort();
      const course = { courseId: item.courseId, title: item.title, sourceGroup: item.sourceGroup, lessonCount: revisions.length, verticalIds };
      courses.push(course);
      if (verticalIds.length !== 1) continue;
      const getLearnerContext = createPgLearnerContextProvider({ pool: publicationPool, manifestSha256: digest, tiers: buildTrackTierMap(course, revisions), verticalId: verticalIds[0] });
      providers.set(course.courseId, getLearnerContext);
      searches.push(createCourseKnowledgeSearchPort({ store: reader, getLearnerContext, env: {} }));
    }
    mounted = {
      manifestSha256: receipt.manifestSha256, sourceCommit: receipt.sourceCommit,
      importedAt: receipt.importedAt, courses, reader,
      learnerContext: async (scope, courseId) => (await providers.get(courseId)?.(scope)) ?? null,
      assignCourse: input => assignPublishedCourse(publicationPool, { ...input, manifestSha256: digest }),
      knowledgeSearch: {
        async searchChunks(input) {
          // Every track provider rechecks the current company membership, active
          // course enrolment and open assessments before reading raw revisions.
          const hits = new Map<string, Awaited<ReturnType<KnowledgeSearchPort["searchChunks"]>>[number]>();
          for (const search of searches) {
            for (const hit of await search.searchChunks(input)) {
              const key = hit.knowledgeBaseId + ":" + hit.chunkIndex;
              if (!hits.has(key) || hits.get(key)!.score < hit.score) hits.set(key, hit);
            }
          }
          const limit = Number.isFinite(input.limit) ? Math.max(1, Math.min(10, Math.floor(input.limit))) : 5;
          return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit);
        },
      },
    };
    return mounted;
  })().finally(() => { mounting = null; });
  return mounting;
}

export function getMountedAcademyContent(): MountedAcademyContent | null {
  return mounted;
}
