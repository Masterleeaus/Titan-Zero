/** Mount and serve the owner-approved shared Academy catalogue (#631).
 * Publication data is global content, not tenant or learner records. Progress,
 * enrolment and competency are separate authorities and are not inferred here.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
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
}

let mounted: MountedAcademyContent | null = null;
let mounting: Promise<MountedAcademyContent> | null = null;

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
    mounted = { manifestSha256: receipt.manifestSha256, sourceCommit: receipt.sourceCommit, importedAt: receipt.importedAt, courses, reader };
    return mounted;
  })().finally(() => { mounting = null; });
  return mounting;
}

export function getMountedAcademyContent(): MountedAcademyContent | null {
  return mounted;
}
