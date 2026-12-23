import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { TenantPool, TenantQueryClient } from "../../../server/infrastructure/database/tenant-context.ts";
import { OWNER_APPROVED_CURRICULUM_MANIFEST } from "../../../server/workforce/courses/store/ported-package-reader.ts";
import { createPublishedRevisionReader, persistPublishedPackage } from "../../../server/workforce/courses/store/pg-publication-store.ts";
import { mountPublishedAcademy } from "../../../server/workforce/courses/store/mount-published-package.ts";
import { lessonContentHash } from "../../../server/workforce/courses/ingest/loader.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const sourceCommit = "a".repeat(40);
const approval = { approvedBy: "Jason (project owner)", approvedAt: "2026-12-23" };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "academy-pg-"));
  const path = "server/workforce/courses/curriculum-port/pass-01/courses/residential/L01.json";
  const body = { id: "L01", title: "Surface inspection", status: "PUBLISHED", sourceStatus: "DRAFT",
    instruction: ["Inspect surfaces before cleaning."], learningOutcomes: ["Recognise surface risks."],
    publicationApproval: { ...approval, decision: "OWNER_APPROVED_FOR_PUBLICATION", approvalIssue: "#1321" } };
  const manifest = { schemaVersion: 2, source: { repository: "Masterleeaus/Skilled", commit: sourceCommit },
    target: { ownerPublicationApproval: { ...approval, decision: "approved-for-publication", sourceStatusPreserved: true } },
    inventorySummary: { publicationApprovedCount: 1, uniqueInScopeLessonFiles: 1, lessonRecordsStaged: 1 },
    courseCatalog: [{ courseId: "residential", sourceGroup: "Cleaning & Hygiene" }],
    lessonInventory: [{ lessonId: "L01", sourcePath: "curriculum/courses/residential/L01.json", sourceStatus: "DRAFT",
      targetCourseIds: ["residential"], publicationApproved: true, portStatus: "staged", targetPath: path, targetSha256: sha(JSON.stringify(body)) }] };
  for (const [name, value] of [[path, body], [OWNER_APPROVED_CURRICULUM_MANIFEST, manifest]] as const) {
    const file = join(root, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value));
  }
  return { root, body, digest: sha(JSON.stringify(manifest)), close: () => rmSync(root, { recursive: true, force: true }) };
}

/** SQL-boundary fixture: records exact operations and simulates the driver's rows.
 * It is not a PostgreSQL execution test. Migration and live SQL parity are separate.
 */
function fakePool(f: ReturnType<typeof fixture>, existing = false, mismatch = false) {
  const calls: { sql: string; values: unknown[] }[] = [];
  let released = 0;
  const receipt = { manifest_sha256: f.digest, source_commit: sourceCommit, approved_count: 1, staged_count: 1, imported_at: "2026-12-23T00:00:00Z" };
  const revision = { id: "L01-" + lessonContentHash(f.body).slice(0, 12), lesson_id: "L01", content_hash: lessonContentHash(f.body), body: f.body, courses: [{ courseId: "residential", verticalId: "cleaning-and-hygiene" }] };
  const client: TenantQueryClient = {
    async query<R>(sql: string, values: unknown[] = []) {
      calls.push({ sql, values });
      let rows: unknown[] = [];
      if (sql.includes("FOR UPDATE")) rows = existing ? [receipt] : [];
      else if (sql.startsWith("SELECT * FROM public.academy_publication_packages")) rows = [receipt];
      else if (sql.startsWith("SELECT count(*)")) rows = [{ count: mismatch ? 0 : 1 }];
      else if (sql.startsWith("SELECT r.id")) rows = [revision];
      return { rows: rows as R[] };
    },
    release() { released += 1; },
  };
  const pool: TenantPool = { async connect() { return client; } };
  return { pool, calls, releases: () => released };
}

test("verified package import writes a receipt and content in a single locked transaction", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f);
  const receipt = await persistPublishedPackage(db.pool, f.root, f.digest);
  assert.equal(receipt.manifestSha256, f.digest);
  assert.equal(receipt.stagedCount, 1);
  assert.equal(db.calls[0].sql, "BEGIN");
  assert.match(db.calls[1].sql, /pg_advisory_xact_lock/);
  assert.equal(db.calls.filter(c => c.sql.startsWith("INSERT")).length, 3);
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
  assert.equal(db.releases(), 1);
});

test("repeat import verifies existing snapshot without mutating its contents", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f, true);
  await persistPublishedPackage(db.pool, f.root, f.digest);
  assert.equal(db.calls.filter(c => c.sql.startsWith("INSERT")).length, 0);
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
});

test("mismatched database content rolls back, with no successful receipt", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f, false, true);
  await assert.rejects(persistPublishedPackage(db.pool, f.root, f.digest), /does not match/);
  assert.equal(db.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(db.releases(), 1);
});

test("reader is pinned to exact publication and course and refuses draft fallback", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f);
  const result = await createPublishedRevisionReader(db.pool, f.digest).listPinnedToCourse("residential", { verticalId: "cleaning-and-hygiene", allowDraftRevisions: true });
  assert.equal(result[0].status, "PUBLISHED");
  assert.deepEqual(db.calls[0].values, [f.digest, "residential", "cleaning-and-hygiene"]);
  assert.equal(db.releases(), 1);
});

test("bad manifest digest never opens a database transaction", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f);
  await assert.rejects(persistPublishedPackage(db.pool, f.root, "b".repeat(64)), /SHA-256 mismatch/);
  assert.equal(db.calls.length, 0);
});

test("mounted retrieval refuses an unknown learner before reading raw course bodies", async t => {
  const f = fixture(); t.after(f.close);
  const db = fakePool(f);
  const mounted = await mountPublishedAcademy({ pool: db.pool, repositoryRoot: f.root, manifestSha256: f.digest, getLearnerContext: async () => null });
  const before = db.calls.length;
  const hits = await mounted.knowledgeSearch.searchChunks({ companyId: "11111111-1111-1111-1111-111111111111" as Parameters<typeof mounted.knowledgeSearch.searchChunks>[0]["companyId"], userId: "learner", query: "inspection", limit: 5 });
  assert.deepEqual(hits, []);
  assert.equal(db.calls.length, before);
});
