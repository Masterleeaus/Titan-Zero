import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { attestAcademyPublication } from "../../../scripts/attest-academy-publication.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  OWNER_APPROVED_CURRICULUM_MANIFEST,
  importOwnerApprovedCoursePackage,
  loadOwnerApprovedCoursePackage,
} from "../../../server/workforce/courses/store/ported-package-reader.ts";
import { CourseRevisionStore } from "../../../server/workforce/courses/store/revision-store.ts";

const targetPath = "server/workforce/courses/curriculum-port/pass-01/courses/residential/L01.json";
const approvedBy = "Jason (project owner)";
const approvedAt = "2026-12-23";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "academy-package-"));
  const body = {
    id: "L01", title: "Cleaning method", status: "PUBLISHED", sourceStatus: "DRAFT",
    instruction: [{ text: "Inspect the surface." }],
    learningOutcomes: ["Choose the correct method."],
    knowledgeChecks: [{ question: "Which method?", correctAnswer: "Inspect first." }],
    publicationApproval: { decision: "OWNER_APPROVED_FOR_PUBLICATION", approvalIssue: "#1321", approvedBy, approvedAt },
  };
  const entry = {
    lessonId: "L01", sourcePath: "curriculum/courses/residential/L01.json", sourceStatus: "DRAFT",
    targetCourseIds: ["residential"], publicationApproved: true, portStatus: "staged", targetPath,
    targetSha256: digest(JSON.stringify(body)),
  };
  const manifest = {
    schemaVersion: 2, source: { repository: "Masterleeaus/Skilled", commit: "a".repeat(40) },
    target: { ownerPublicationApproval: { decision: "approved-for-publication", approvedBy, approvedAt, sourceStatusPreserved: true } },
    inventorySummary: { publicationApprovedCount: 1, uniqueInScopeLessonFiles: 1, lessonRecordsStaged: 1 },
    courseCatalog: [{ courseId: "residential", sourceGroup: "Cleaning & Hygiene" }],
    lessonInventory: [entry],
  };
  const write = (path: string, data: unknown) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  };
  const save = () => { write(targetPath, body); write(OWNER_APPROVED_CURRICULUM_MANIFEST, manifest); };
  save();
  return { root, body, entry, manifest, write, save, close: () => rmSync(root, { recursive: true, force: true }) };
}
test("imports published records idempotently and preserves learner knowledge checks for native policy", (t) => {
  const f = fixture(); t.after(f.close);
  const store = new CourseRevisionStore();
  const first = importOwnerApprovedCoursePackage(store, f.root, { expectedManifestSha256: digest(JSON.stringify(f.manifest)) });
  assert.equal(first.report.loadedLessons, 1);
  assert.equal(first.report.assessorFilesRead, 0);
  assert.equal(first.write.inserted, 1);
  assert.deepEqual(first.revisions[0].body, f.body);
  assert.equal(importOwnerApprovedCoursePackage(store, f.root).write.unchanged, 1);
});
test("rejects mismatched full and staged counts and unsupported staging state", (t) => {
  const f = fixture(); t.after(f.close);
  f.manifest.inventorySummary.uniqueInScopeLessonFiles = 759; f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /inventory/);
  f.manifest.inventorySummary.uniqueInScopeLessonFiles = 1;
  f.manifest.inventorySummary.lessonRecordsStaged = 0; f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /staged inventory/);
  f.manifest.inventorySummary.lessonRecordsStaged = 1;
  f.entry.portStatus = "typo"; f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /inventory entry/);
});
test("rejects truthy non-boolean approval, invalid date and duplicate mappings", (t) => {
  const f = fixture(); t.after(f.close);
  f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, { ...f.manifest, lessonInventory: [{ ...f.entry, publicationApproved: "false" }] });
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /inventory entry/);
  f.manifest.target.ownerPublicationApproval.approvedAt = "2026-02-30"; f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /approval/);
  f.manifest.target.ownerPublicationApproval.approvedAt = approvedAt;
  f.manifest.courseCatalog.push({ ...f.manifest.courseCatalog[0] }); f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /mapping/);
});
test("rejects assessor paths, wrong lesson filenames, and symlinked learner files", (t) => {
  const f = fixture(); t.after(f.close);
  f.entry.targetPath = "server/workforce/courses/curriculum-port/pass-16/assessments/L01.json"; f.save();
  f.write(f.entry.targetPath, f.body);
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /incomplete manifest metadata/);
  f.entry.targetPath = targetPath.replace("L01.json", "OTHER.json"); f.save();
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /incomplete manifest metadata/);
  f.entry.targetPath = targetPath; f.save();
  f.write("elsewhere.json", f.body); rmSync(join(f.root, targetPath));
  symlinkSync(join(f.root, "elsewhere.json"), join(f.root, targetPath));
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /symlink/);
});
test("rejects an assessor-shaped body or a missing instruction even with matching file digest", (t) => {
  const f = fixture(); t.after(f.close);
  const malformed = { ...f.body, answerKey: ["private"] };
  f.entry.targetSha256 = digest(JSON.stringify(malformed));
  f.write(targetPath, malformed); f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, f.manifest);
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /published target record/);
  const missing = { ...f.body, instruction: [] };
  f.entry.targetSha256 = digest(JSON.stringify(missing));
  f.write(targetPath, missing); f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, f.manifest);
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root), /published target record/);
});
test("rejects manifest tampering and lesson tampering with pinned integrity", (t) => {
  const f = fixture(); t.after(f.close);
  const expectedManifestSha256 = digest(JSON.stringify(f.manifest));
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root, { expectedManifestSha256: "b".repeat(64) }), /SHA-256 mismatch/);
  f.write(targetPath, { ...f.body, title: "tampered" });
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root, { expectedManifestSha256 }), /SHA-256 mismatch/);
  f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, { ...f.manifest, lessonInventory: [{ ...f.entry, targetSha256: undefined }] });
  const unpinned = { ...f.manifest, lessonInventory: [{ ...f.entry, targetSha256: undefined }] };
  assert.throws(() => loadOwnerApprovedCoursePackage(f.root, { expectedManifestSha256: digest(JSON.stringify(unpinned)) }), /incomplete manifest metadata/);
});
test("mounts explicit staged cohort while retaining approved queued entries", (t) => {
  const f = fixture(); t.after(f.close);
  const queued = { ...f.entry, lessonId: "L02", targetPath: null, portStatus: "queued", targetSha256: undefined };
  f.manifest.inventorySummary.uniqueInScopeLessonFiles = 2;
  f.manifest.inventorySummary.publicationApprovedCount = 2;
  f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, { ...f.manifest, lessonInventory: [f.entry, queued] });
  const result = loadOwnerApprovedCoursePackage(f.root);
  assert.equal(result.report.loadedLessons, 1);
  assert.equal(result.report.skippedNotStaged, 1);
});

test("release attestation fills only absent learner hashes and remains idempotent", (t) => {
  const f = fixture(); t.after(f.close);
  const unpinned = { ...f.manifest, lessonInventory: [{ ...f.entry, targetSha256: undefined }] };
  f.write(OWNER_APPROVED_CURRICULUM_MANIFEST, unpinned);
  assert.throws(() => attestAcademyPublication(f.root), /digests absent/);
  const before = readFileSync(join(f.root, targetPath));
  const receipt = attestAcademyPublication(f.root, true);
  assert.equal(receipt.addedDigests, 1);
  assert.equal(receipt.loadedLessons, 1);
  assert.equal(receipt.assessorFilesRead, 0);
  assert.deepEqual(readFileSync(join(f.root, targetPath)), before);
  assert.equal(attestAcademyPublication(f.root).manifestSha256, receipt.manifestSha256);
  assert.equal(attestAcademyPublication(f.root, true).addedDigests, 0);
});
test("release attestation refuses to re-sign a changed lesson", (t) => {
  const f = fixture(); t.after(f.close);
  const manifestBefore = readFileSync(join(f.root, OWNER_APPROVED_CURRICULUM_MANIFEST));
  f.write(targetPath, { ...f.body, title: "Changed lesson" });
  assert.throws(() => attestAcademyPublication(f.root, true), /SHA-256 mismatch/);
  assert.deepEqual(readFileSync(join(f.root, OWNER_APPROVED_CURRICULUM_MANIFEST)), manifestBefore);
});
// Exercise the actual checked-in release package, not only green synthetic fixtures.
test("the real owner-approved Skilled package is complete and loads through the pinned native reader", () => {
  const root = process.cwd();
  const manifestBytes = readFileSync(join(root, OWNER_APPROVED_CURRICULUM_MANIFEST));
  const expectedManifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
  const result = loadOwnerApprovedCoursePackage(root, { expectedManifestSha256 });
  assert.equal(result.report.approvedInventoryCount, 759);
  assert.equal(result.report.loadedLessons, 759);
  assert.equal(result.report.skippedNotStaged, 0);
  assert.equal(result.report.assessorFilesRead, 0);
  const courses = new Set(result.revisions.flatMap(revision => revision.courses.map(course => course.courseId)));
  assert.equal(courses.size, 23);
  assert.equal(courses.has("handyman"), false);
  const gardenLesson = result.revisions.find(revision => revision.lessonId === "handyman-work-L04");
  assert.deepEqual(gardenLesson?.courses.map(course => course.courseId), ["garden"]);
  for (const revision of result.revisions) assert.equal(Object.hasOwn(revision.body, "assessmentRubric"), false);
});
