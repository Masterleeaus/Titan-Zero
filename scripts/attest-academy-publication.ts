/** Release-only Academy package attestation (#1321/#631).
 * Run on a reviewed source checkout, never on an untrusted deployed tree.
 * Default checks an already attested manifest; --write fills absent digests
 * only after the canonical reader validates every staged lesson.
 * No approval/status, curriculum body or assessment file is modified.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { OWNER_APPROVED_CURRICULUM_MANIFEST, loadOwnerApprovedCoursePackage } from "../server/workforce/courses/store/ported-package-reader.ts";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
interface Entry { lessonId: string; portStatus: string; targetPath: string | null; targetSha256?: string }
interface Manifest { lessonInventory: Entry[] }
export function attestAcademyPublication(root: string, write = false) {
  const repositoryRoot = realpathSync(root);
  const manifestPath = resolve(repositoryRoot, OWNER_APPROVED_CURRICULUM_MANIFEST);
  const original = readFileSync(manifestPath);
  const before = loadOwnerApprovedCoursePackage(repositoryRoot);
  if (!before.report.loadedLessons) throw new Error("No staged curriculum to attest");
  const manifest = JSON.parse(original.toString("utf8")) as Manifest;
  let added = 0;
  for (const entry of manifest.lessonInventory) {
    if (entry.portStatus !== "staged") continue;
    if (!entry.targetPath) throw new Error("Missing staged target: " + entry.lessonId);
    const path = resolve(repositoryRoot, entry.targetPath);
    if (!path.startsWith(repositoryRoot + sep) || realpathSync(path) !== path) {
      throw new Error("Unsafe learner target: " + entry.lessonId);
    }
    const actual = sha(readFileSync(path));
    if (entry.targetSha256 !== undefined && entry.targetSha256 !== actual) {
      throw new Error("Existing lesson attestation mismatch: " + entry.lessonId);
    }
    if (entry.targetSha256 === undefined) {
      entry.targetSha256 = actual; added++;
    }
  }
  if (added && !write) throw new Error(`${added} staged lesson digests absent; attest reviewed checkout with --write`);
  if (added) {
    // Preserve the manifest exactly if no change is needed; otherwise perform
    // a single atomic replacement. Never rewrite a conflicting existing hash.
    if (!readFileSync(manifestPath).equals(original)) throw new Error("Manifest changed during attestation");
    const temp = manifestPath + ".attest-" + process.pid;
    try {
      writeFileSync(temp, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
      renameSync(temp, manifestPath);
    } finally { rmSync(temp, { force: true }); }
  }
  const manifestSha256 = sha(readFileSync(manifestPath));
  const verified = loadOwnerApprovedCoursePackage(repositoryRoot, { expectedManifestSha256: manifestSha256 });
  if (verified.report.loadedLessons !== before.report.loadedLessons) throw new Error("Publication cohort changed during attestation");
  return { ...verified.report, addedDigests: added, manifestSha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const unknown = process.argv.slice(2).filter(arg => arg !== "--write");
  if (unknown.length) throw new Error("Usage: node --experimental-transform-types scripts/attest-academy-publication.ts [--write]");
  console.log(JSON.stringify(attestAcademyPublication(process.cwd(), process.argv.includes("--write")), null, 2));
}
