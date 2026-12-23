/** Mount and serve the owner-approved shared Academy catalogue (#631).
 * Publication data is global content, not tenant or learner records. Progress,
 * enrolment and competency are separate authorities and are not inferred here.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
import { tryCompanyId } from "../../../services/ai-runtime/company.ts";
import type { KnowledgeChunkHit, KnowledgeSearchPort } from "../../runtime/knowledge-retrieval.ts";
import { DEFAULT_MAX_RESULTS, MAX_RESULTS_CAP } from "../../runtime/knowledge-retrieval.ts";
import { answerMaterial, screenPassageText, stripAssessmentData } from "../knowledge/policy.ts";
import { MAX_PASSAGE_CHARS } from "../knowledge/types.ts";
import { queryTerms } from "./search-port.ts";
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
}

let mounted: MountedAcademyContent | null = null;
let mounting: Promise<MountedAcademyContent> | null = null;

function textLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") { if (value.trim()) out.push(value); }
  else if (Array.isArray(value)) { for (const item of value) textLeaves(item, out); }
  else if (value && typeof value === "object") { for (const item of Object.values(value as Record<string, unknown>)) textLeaves(item, out); }
  return out;
}

/** Published curriculum is shared owner-approved learning material. Search is still
 * bound to the authenticated runtime company and actor and excludes assessment data.
 */
function createPublishedKnowledgeSearch(reader: MountedAcademyContent["reader"], courseIds: readonly string[]): KnowledgeSearchPort {
  return {
    async searchChunks(input) {
      const companyId = tryCompanyId(input?.companyId);
      if (!companyId || typeof input.userId !== "string" || !input.userId.trim()) return [];
      const terms = queryTerms(input.query);
      if (!terms.length) return [];
      const requested = typeof input.limit === "number" && Number.isFinite(input.limit)
        ? Math.max(1, Math.floor(input.limit)) : DEFAULT_MAX_RESULTS;
      const limit = Math.min(MAX_RESULTS_CAP, requested);
      const seen = new Set<string>();
      const matches: Array<{ hit: KnowledgeChunkHit; score: number }> = [];
      for (const courseId of courseIds) {
        const revisions = await reader.listPinnedToCourse(courseId);
        for (const revision of revisions) {
          if (seen.has(revision.id)) continue;
          seen.add(revision.id);
          const secrets = answerMaterial(revision.body);
          textLeaves(stripAssessmentData(revision.body)).forEach((text, chunkIndex) => {
            if (!screenPassageText(text, secrets).allowed) return;
            const matched = terms.filter(term => text.toLowerCase().includes(term)).length;
            if (!matched) return;
            const score = matched / terms.length;
            matches.push({ score, hit: {
              knowledgeBaseId: revision.id,
              chunkIndex,
              chunkText: text.slice(0, MAX_PASSAGE_CHARS),
              companyId,
              score,
            } });
          });
        }
      }
      matches.sort((a, b) => b.score - a.score);
      return matches.slice(0, limit).map(item => item.hit);
    },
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
    const digest = options.manifestSha256 ?? process.env.TITAN_ACADEMY_MANIFEST_SHA256
      ?? createHash("sha256").update(manifestBytes).digest("hex");
    if (!/^[a-f0-9]{64}$/.test(digest) || createHash("sha256").update(manifestBytes).digest("hex") !== digest) {
      throw new Error("Academy manifest digest does not match the deployed package");
    }
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
      courseCatalog?: Array<{ courseId?: unknown; title?: unknown; sourceGroup?: unknown }>;
    };
    if (!Array.isArray(manifest.courseCatalog)) throw new Error("Academy course catalogue is missing");
    const receipt = await persistPublishedPackage(options.pool ?? appPool, root, digest);
    const reader = createPublishedRevisionReader(options.pool ?? appPool, digest);
    const courses: AcademyCourseSummary[] = [];
    for (const item of manifest.courseCatalog) {
      if (typeof item.courseId !== "string" || typeof item.title !== "string" || typeof item.sourceGroup !== "string") {
        throw new Error("Academy course catalogue entry is invalid");
      }
      const revisions = await reader.listPinnedToCourse(item.courseId);
      const verticalIds = [...new Set(revisions.flatMap((revision) => revision.courses
        .filter((pin) => pin.courseId === item.courseId).map((pin) => pin.verticalId)))].sort();
      courses.push({ courseId: item.courseId, title: item.title, sourceGroup: item.sourceGroup, lessonCount: revisions.length, verticalIds });
    }
    mounted = { manifestSha256: receipt.manifestSha256, sourceCommit: receipt.sourceCommit, importedAt: receipt.importedAt, courses, reader, knowledgeSearch: createPublishedKnowledgeSearch(reader, courses.map(item => item.courseId)) };
    return mounted;
  })().finally(() => { mounting = null; });
  return mounting;
}

export function getMountedAcademyContent(): MountedAcademyContent | null {
  return mounted;
}
