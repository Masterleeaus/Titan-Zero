import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const archive = "vendor/field-service-workforce-originals";
const groups = ["field-interaction-engine", "field-workforce-domain", "field-workforce-source"];
const manifests = new Set(["SOURCE-MANIFEST.json", "SOURCE-MANIFEST-P003.json", "SOURCE-MANIFEST-P004.json"]);
const trackedFiles = () => execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

function archiveFiles(path) {
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap(entry => {
    const file = `${path}/${entry.name}`;
    if (entry.isDirectory()) return archiveFiles(file);
    assert.ok(entry.isFile(), `Reference tree contains a non-regular file: ${file}`);
    return [file];
  });
}

test("all field workforce reference payloads retain their manifest-pinned Git blobs", () => {
  const tracked = trackedFiles();
  assert.deepEqual(tracked.filter(file => groups.some(group => file.startsWith(`packages/${group}/`))), [], "Reference originals must not return to a package path");
  for (const group of groups) {
    const groupRoot = `${archive}/${group}/`;
    const files = archiveFiles(groupRoot.slice(0, -1));
    const metadata = files.filter(file => {
      const name = file.slice(groupRoot.length);
      return name === "README.md" || manifests.has(name);
    });
    const pins = new Set();
    let manifestCount = 0;
    for (const file of metadata) {
      if (!manifests.has(file.slice(groupRoot.length))) continue;
      manifestCount++;
      const { files: entries } = JSON.parse(readFileSync(join(root, file), "utf8"));
      assert.ok(Array.isArray(entries) && entries.length > 0);
      for (const { destination, blob, sha } of entries) {
        const expected = blob ?? sha;
        assert.match(expected, /^[0-9a-f]{40}$/);
        assert.ok(destination.startsWith(groupRoot) && destination.split("/").every(part => part !== ".." && part !== "." && part !== ""), "Reference manifest must stay in its group");
        assert.ok(!pins.has(destination) && !metadata.includes(destination), `Invalid duplicate or metadata pin: ${destination}`);
        pins.add(destination);
        assert.ok(lstatSync(join(root, destination)).isFile());
        const bytes = readFileSync(join(root, destination));
        const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
        assert.equal(hash, expected, destination);
      }
    }
    assert.equal(manifestCount, group === "field-workforce-source" ? 3 : 1);
    assert.deepEqual([...pins].sort(), files.filter(file => !metadata.includes(file)).sort());
  }
});

test("ordinary application and tooling paths cannot reference field workforce archives", () => {
  const dockerIgnore = readFileSync(join(root, ".dockerignore"), "utf8").split(/\r?\n/);
  assert.ok(dockerIgnore.includes(archive), "Reference archive must not enter Docker's build context");
  assert.ok(!dockerIgnore.some(line => line.startsWith("!") && line.includes(archive)), "Reference archive must stay out of Docker's build context");
  const roots = ["server/", "client/", "shared/", "packages/", "scripts/", "tests/", ".github/", "plugins/"];
  const runtimeConfig = /^(?:package(?:-lock)?\.json|(?:Dockerfile|docker-compose|compose|tsconfig|vite|webpack|deploy)[^/]*)$/;
  const textCode = /\.(?:[mc]?[tj]sx?|json|sh|ya?ml|[mc]ts)$/;
  const forbiddenReference = /(?:field-service-workforce-originals|field-interaction-engine|field-workforce-domain|field-workforce-source)/;
  const harness = "tests/infrastructure/field-workforce-reference-boundary.test.mjs";
  for (const file of trackedFiles().filter(file => file !== harness &&
    (runtimeConfig.test(file) || (textCode.test(file) && roots.some(prefix => file.startsWith(prefix)))))) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), forbiddenReference, file);
  }
});
