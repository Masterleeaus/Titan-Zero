/**
 * Repeatable reader for the versioned Skilled content package owned by #1321.
 *
 * This converts only owner-approved, staged learner lesson records into the native
 * LessonRevision shape consumed by the course knowledge store. Assessor files are never
 * read here. The caller remains responsible for tenant access, enrolment and persistence.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, resolve, sep } from "node:path";
import { SERVICE_GROUP_SLUGS, lessonContentHash } from "../ingest/loader.ts";
import type { CourseRef, LessonRevision } from "../knowledge/types.ts";
import type { CourseRevisionStore } from "./revision-store.ts";

export const OWNER_APPROVED_CURRICULUM_MANIFEST =
  "server/workforce/courses/curriculum-port/pass-01/CURRICULUM-PORT-MANIFEST.json";

export interface PublishedPackageLoadReport {
  packageCommit: string;
  approvedInventoryCount: number;
  stagedInventoryCount: number;
  loadedLessons: number;
  skippedNotStaged: number;
  assessorFilesRead: 0;
}

export interface PublishedPackageLoadResult {
  revisions: LessonRevision[];
  report: PublishedPackageLoadReport;
}

interface ManifestLesson {
  lessonId: string;
  title?: string;
  sourcePath: string;
  sourceStatus: string;
  targetCourseIds: string[];
  publicationApproved: boolean;
  portStatus: string;
  targetPath: string | null;
  targetSha256?: string;
}

interface CoursePackageManifest {
  schemaVersion: number;
  source: { repository: string; commit: string };
  target: {
    ownerPublicationApproval?: {
      decision?: string;
      approvedBy?: string;
      approvedAt?: string;
      sourceStatusPreserved?: boolean;
    };
  };
  inventorySummary: {
    publicationApprovedCount: number;
    uniqueInScopeLessonFiles: number;
    lessonRecordsStaged: number;
  };
  courseCatalog: Array<{ courseId: string; sourceGroup: string }>;
  lessonInventory: ManifestLesson[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path: string, expectedSha256?: string): unknown {
  try {
    const bytes = readFileSync(path);
    if (expectedSha256 !== undefined && (!/^[a-f0-9]{64}$/.test(expectedSha256) || createHash("sha256").update(bytes).digest("hex") !== expectedSha256)) {
      throw new Error("package SHA-256 mismatch");
    }
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`cannot read published course package file ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function safePackagePath(repositoryRoot: string, packagePath: string): string {
  if (typeof packagePath !== "string" || packagePath.length === 0 || isAbsolute(packagePath)) {
    throw new TypeError("course package target path must be a non-empty relative path");
  }
  const root = resolve(repositoryRoot);
  const target = resolve(root, packagePath);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new TypeError("course package target path escapes the repository root");
  }
  // Refuse redirects to other files, including symlinks inside the checkout.
  const actualRoot = realpathSync(root);
  if (existsSync(target) && realpathSync(target) !== resolve(actualRoot, packagePath)) {
    throw new Error("course package path resolves through a symlink");
  }
  return target;
}

const LESSON_ID = /^[A-Za-z0-9_-]{1,87}$/;
const LEARNER_PATH = /^server\/workforce\/courses\/curriculum-port\/pass-\d+\/(?:courses|shared|modules)\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.json$/;
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
function validApprovalDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A deployment-supplied manifest digest pins the exact approved package.
 * A pinned manifest must include a raw-byte SHA-256 for every staged learner file.
 * Without a pin, structural checks alone do not establish release attestation.
 */
export interface PublishedPackageIntegrityOptions {
  expectedManifestSha256?: string;
}

/**
 * Reads staged records from the central #1321 manifest, validates the owner approval
 * receipt and each target lesson, then returns native revisions. Records not yet staged
 * are counted and skipped; a staged record with missing or inconsistent data fails closed.
 */
export function loadOwnerApprovedCoursePackage(repositoryRoot: string, integrity: PublishedPackageIntegrityOptions = {}): PublishedPackageLoadResult {
  const root = resolve(repositoryRoot);
  const manifestPath = safePackagePath(root, OWNER_APPROVED_CURRICULUM_MANIFEST);
  if (!existsSync(manifestPath)) throw new Error("owner-approved course package manifest is missing");
  const raw = readJson(manifestPath, integrity.expectedManifestSha256);
  if (!isRecord(raw)) throw new TypeError("course package manifest must be an object");
  const manifest = raw as unknown as CoursePackageManifest;

  const sourceCommit = manifest.source?.commit;
  const approval = manifest.target?.ownerPublicationApproval;
  if (
    manifest.schemaVersion !== 2
    || manifest.source?.repository !== "Masterleeaus/Skilled"
    || typeof sourceCommit !== "string"
    || !/^[a-f0-9]{40}$/i.test(sourceCommit)
    || approval?.decision !== "approved-for-publication"
    || !nonEmpty(approval.approvedBy)
    || !validApprovalDate(approval.approvedAt)
    || approval.sourceStatusPreserved !== true
  ) {
    throw new Error("course package approval or source provenance is invalid");
  }
  if (
    !Array.isArray(manifest.lessonInventory)
    || !Array.isArray(manifest.courseCatalog)
    || !Number.isSafeInteger(manifest.inventorySummary?.publicationApprovedCount)
    || manifest.inventorySummary.publicationApprovedCount !== manifest.lessonInventory.length
    || manifest.inventorySummary.uniqueInScopeLessonFiles !== manifest.lessonInventory.length
    || manifest.lessonInventory.length === 0
    || !Number.isSafeInteger(manifest.inventorySummary.lessonRecordsStaged)
  ) {
    throw new Error("course package inventory is incomplete or inconsistent");
  }

  const verticalByCourse = new Map<string, string>();
  for (const course of manifest.courseCatalog) {
    if (!course || !nonEmpty(course.courseId) || course.courseId === "handyman" || typeof course.sourceGroup !== "string" || verticalByCourse.has(course.courseId)) {
      throw new Error("course package contains an invalid course mapping");
    }
    const verticalId = SERVICE_GROUP_SLUGS[course.sourceGroup];
    if (!verticalId) throw new Error(`course package references an unknown service group: ${course.sourceGroup}`);
    verticalByCourse.set(course.courseId, verticalId);
  }

  const inventoryIds = new Set<string>();
  for (const item of manifest.lessonInventory) {
    if (!item || typeof item.lessonId !== "string" || !LESSON_ID.test(item.lessonId)
      || inventoryIds.has(item.lessonId) || item.publicationApproved !== true
      || !nonEmpty(item.sourcePath) || !nonEmpty(item.sourceStatus)
      || !Array.isArray(item.targetCourseIds) || item.targetCourseIds.length === 0
      || new Set(item.targetCourseIds).size !== item.targetCourseIds.length
      || item.targetCourseIds.some((id) => !verticalByCourse.has(id))
      || !["staged", "queued"].includes(item.portStatus)
      || (item.portStatus === "queued" && item.targetPath !== null)) {
      throw new Error("invalid or duplicate course inventory entry");
    }
    inventoryIds.add(item.lessonId);
  }
  const staged = manifest.lessonInventory.filter((item) => item.portStatus === "staged");
  if (staged.length !== manifest.inventorySummary.lessonRecordsStaged) {
    throw new Error("course package staged inventory count is inconsistent");
  }
  const stagedIds = new Set<string>();
  const revisions: LessonRevision[] = [];
  for (const item of staged) {
    if (
      !item
      || typeof item.lessonId !== "string"
      || !item.lessonId
      || item.publicationApproved !== true
      || typeof item.sourcePath !== "string"
      || typeof item.sourceStatus !== "string"
      || !Array.isArray(item.targetCourseIds)
      || typeof item.targetPath !== "string"
      || !LEARNER_PATH.test(item.targetPath)
      || !item.targetPath.endsWith("/" + item.lessonId + ".json")
      || (integrity.expectedManifestSha256 !== undefined && typeof item.targetSha256 !== "string")
    ) {
      throw new Error("a staged course lesson has incomplete manifest metadata");
    }
    if (stagedIds.has(item.lessonId)) throw new Error(`duplicate staged lesson id: ${item.lessonId}`);
    stagedIds.add(item.lessonId);

    const body = readJson(safePackagePath(root, item.targetPath), item.targetSha256);
    if (
      !isRecord(body)
      || body.id !== item.lessonId
      || !nonEmpty(body.title)
      || !Array.isArray(body.instruction) || body.instruction.length === 0
      || !Array.isArray(body.learningOutcomes) || body.learningOutcomes.length === 0
      || ["answerKey", "assessmentRubric", "assessorOnly", "assessment", "answers"].some((key) => Object.hasOwn(body, key))
      || body.status !== "PUBLISHED"
      || body.sourceStatus !== item.sourceStatus
      || !isRecord(body.publicationApproval)
      || body.publicationApproval.decision !== "OWNER_APPROVED_FOR_PUBLICATION"
      || body.publicationApproval.approvalIssue !== "#1321"
      || body.publicationApproval.approvedBy !== approval.approvedBy
      || body.publicationApproval.approvedAt !== approval.approvedAt
    ) {
      throw new Error(`published target record does not match its approved manifest entry: ${item.lessonId}`);
    }

    const courses: CourseRef[] = [...new Set(item.targetCourseIds)]
      .filter((courseId) => courseId !== "handyman")
      .map((courseId) => {
        const verticalId = verticalByCourse.get(courseId);
        if (!verticalId) throw new Error(`lesson ${item.lessonId} references unknown target course ${courseId}`);
        return { courseId, verticalId };
      })
      .sort((a, b) => a.courseId.localeCompare(b.courseId));
    if (courses.length === 0) throw new Error(`published lesson ${item.lessonId} has no in-scope course placement`);

    const contentHash = lessonContentHash(body);
    revisions.push({
      id: `${item.lessonId}-${contentHash.slice(0, 12)}`,
      lessonId: item.lessonId,
      status: "PUBLISHED",
      contentHash,
      courses,
      body,
    });
  }

  return {
    revisions,
    report: {
      packageCommit: sourceCommit,
      approvedInventoryCount: manifest.inventorySummary.publicationApprovedCount,
      stagedInventoryCount: staged.length,
      loadedLessons: revisions.length,
      skippedNotStaged: manifest.lessonInventory.length - staged.length,
      assessorFilesRead: 0,
    },
  };
}

export interface PublishedPackageImportResult extends PublishedPackageLoadResult {
  write: { inserted: number; updated: number; unchanged: number };
}

/**
 * Imports the validated learner-safe revisions into the existing native revision store.
 * This operation does not touch assessor files and is idempotent for an unchanged package.
 */
export function importOwnerApprovedCoursePackage(
  store: Pick<CourseRevisionStore, "upsert">,
  repositoryRoot: string,
  integrity: PublishedPackageIntegrityOptions = {},
): PublishedPackageImportResult {
  const loaded = loadOwnerApprovedCoursePackage(repositoryRoot, integrity);
  const write = store.upsert(loaded.revisions);
  return { ...loaded, write };
}
