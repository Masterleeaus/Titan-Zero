/** Native durable storage for approved, pinned Academy curriculum (#631).
 * The shared catalogue contains no tenant data. Only trusted server code may
 * read raw lesson bodies. Learner/AI access still goes through live enrolment,
 * assessment and revision policy; never expose this repository as a route.
 */
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
import { lessonContentHash } from "../ingest/loader.ts";
import type { LessonRevision, CourseRef } from "../knowledge/types.ts";
import { loadOwnerApprovedCoursePackage } from "./ported-package-reader.ts";
import type { RevisionPinReadOptions } from "./revision-store.ts";
import { CourseRevisionStore } from "./revision-store.ts";

const DIGEST = /^[a-f0-9]{64}$/;
export interface PublicationReceipt {
  manifestSha256: string;
  sourceCommit: string;
  approvedCount: number;
  stagedCount: number;
  importedAt: string;
}
interface ReceiptRow {
  manifest_sha256: string; source_commit: string;
  approved_count: number; staged_count: number; imported_at: string | Date;
}
interface RevisionRow {
  id: string; lesson_id: string; content_hash: string; body: unknown; courses: CourseRef[];
}
function checkedDigest(value: string): string {
  if (!DIGEST.test(value)) throw new Error("Invalid Academy publication digest");
  return value;
}
function receiptOf(row: ReceiptRow): PublicationReceipt {
  return {
    manifestSha256: row.manifest_sha256, sourceCommit: row.source_commit,
    approvedCount: row.approved_count, stagedCount: row.staged_count,
    importedAt: new Date(row.imported_at).toISOString(),
  };
}

/** Validate on disk before opening a transaction; publish the entire staged cohort
 * atomically. Existing packages are verified, never overwritten or reactivated.
 */
export async function persistPublishedPackage(pool: TenantPool, repositoryRoot: string, manifestSha256: string): Promise<PublicationReceipt> {
  const digest = checkedDigest(manifestSha256);
  const { revisions, report } = loadOwnerApprovedCoursePackage(repositoryRoot, { expectedManifestSha256: digest });
  if (!revisions.length) throw new Error("No staged Academy lessons to mount");
  // Reuse canonical revision validation before issuing any SQL.
  new CourseRevisionStore().upsert(revisions);
  const records = revisions.map(r => ({ id: r.id, lesson_id: r.lessonId, content_hash: r.contentHash, body: r.body }));
  const placements = revisions.flatMap(r => r.courses.map(p => ({ revision_id: r.id, course_id: p.courseId, vertical_id: p.verticalId })));
  const client = await pool.connect();
  let destroy: unknown;
  try {
    await client.query("BEGIN");
    // Serialize package imports, including concurrent deployments of different versions.
    await client.query("SELECT pg_advisory_xact_lock(631, 1321)");
    const existing = await client.query<ReceiptRow>(
      "SELECT * FROM public.academy_publication_packages WHERE manifest_sha256 = $1 FOR UPDATE", [digest]);
    if (!existing.rows.length) {
      await client.query(
        "INSERT INTO public.academy_publication_packages(manifest_sha256,source_commit,approved_count,staged_count) VALUES ($1,$2,$3,$4)",
        [digest, report.packageCommit.toLowerCase(), report.approvedInventoryCount, revisions.length]);
      await client.query(
        "INSERT INTO public.academy_lesson_revisions(id,lesson_id,content_hash,body) SELECT id,lesson_id,content_hash,body FROM jsonb_to_recordset($1::jsonb) AS r(id text,lesson_id text,content_hash text,body jsonb) ON CONFLICT (id) DO NOTHING",
        [JSON.stringify(records)]);
      await client.query(
        "INSERT INTO public.academy_publication_placements(manifest_sha256,revision_id,course_id,vertical_id) SELECT $1,revision_id,course_id,vertical_id FROM jsonb_to_recordset($2::jsonb) AS p(revision_id text,course_id text,vertical_id text)",
        [digest, JSON.stringify(placements)]);
    }
    const metadata = await client.query<ReceiptRow>("SELECT * FROM public.academy_publication_packages WHERE manifest_sha256=$1", [digest]);
    const row = metadata.rows[0];
    if (!row || row.source_commit !== report.packageCommit.toLowerCase() || row.approved_count !== report.approvedInventoryCount || row.staged_count !== revisions.length) {
      throw new Error("Academy publication receipt conflicts with verified package");
    }
    const revisionMatches = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM jsonb_to_recordset($1::jsonb) AS r(id text,lesson_id text,content_hash text,body jsonb) JOIN public.academy_lesson_revisions a ON a.id=r.id AND a.lesson_id=r.lesson_id AND a.content_hash=r.content_hash AND a.body=r.body",
      [JSON.stringify(records)]);
    const placementMatches = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM jsonb_to_recordset($2::jsonb) AS p(revision_id text,course_id text,vertical_id text) JOIN public.academy_publication_placements a ON a.manifest_sha256=$1 AND a.revision_id=p.revision_id AND a.course_id=p.course_id AND a.vertical_id=p.vertical_id",
      [digest, JSON.stringify(placements)]);
    const placementCount = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.academy_publication_placements WHERE manifest_sha256=$1", [digest]);
    if (revisionMatches.rows[0]?.count !== revisions.length || placementMatches.rows[0]?.count !== placements.length || placementCount.rows[0]?.count !== placements.length) {
      throw new Error("Stored Academy publication does not match verified package");
    }
    const receipt = receiptOf(row);
    await client.query("COMMIT");
    return receipt;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { destroy = rollbackError; }
    throw error;
  } finally { client.release(destroy); }
}

/** Exact-package reader. Never chooses the latest package implicitly and never
 * returns drafts. Caller must enforce active learner context before using it.
 */
export function createPublishedRevisionReader(pool: TenantPool, manifestSha256: string) {
  const digest = checkedDigest(manifestSha256);
  return {
    async listPinnedToCourse(courseId: string, options: RevisionPinReadOptions = {}): Promise<LessonRevision[]> {
      const client = await pool.connect();
      try {
        const result = await client.query<RevisionRow>(
          "SELECT r.id,r.lesson_id,r.content_hash,r.body,jsonb_agg(jsonb_build_object('courseId',p.course_id,'verticalId',p.vertical_id) ORDER BY p.course_id) AS courses FROM public.academy_lesson_revisions r JOIN public.academy_publication_placements p ON p.revision_id=r.id AND p.manifest_sha256=$1 WHERE EXISTS (SELECT 1 FROM public.academy_publication_placements q WHERE q.manifest_sha256=$1 AND q.revision_id=r.id AND q.course_id=$2 AND ($3::text IS NULL OR q.vertical_id=$3)) GROUP BY r.id,r.lesson_id,r.content_hash,r.body ORDER BY r.id",
          [digest, courseId, options.verticalId ?? null]);
        return result.rows.map(row => {
          if (lessonContentHash(row.body) !== row.content_hash) throw new Error("Academy revision integrity mismatch");
          return { id: row.id, lessonId: row.lesson_id, contentHash: row.content_hash, status: "PUBLISHED", body: row.body, courses: row.courses };
        });
      } finally { client.release(); }
    },
  };
}
