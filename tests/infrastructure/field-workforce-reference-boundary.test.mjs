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
const requiredManifests = new Map(groups.map(group => [group, group === "field-workforce-source"
  ? ["SOURCE-MANIFEST.json", "SOURCE-MANIFEST-P003.json", "SOURCE-MANIFEST-P004.json"]
  : group === "field-workforce-domain" ? ["SOURCE-MANIFEST.json", "SOURCE-MANIFEST-P010.json"] : ["SOURCE-MANIFEST.json"]]));
const isManifest = name => /^SOURCE-MANIFEST(?:-P[0-9]{3})?\.json$/.test(name);

// Accept existing donor manifest schemas without accepting contradictory pins.
function manifestValue(entry, keys) {
  assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), "Invalid manifest entry");
  const values = keys.filter(key => Object.hasOwn(entry, key)).map(key => entry[key]);
  assert.ok(values.length > 0 && values.every(value => typeof value === "string" && value === values[0]),
    `Missing or inconsistent manifest fields: ${keys.join("/")}`);
  return values[0];
}

function manifestPin(entry) {
  return {
    destination: manifestValue(entry, ["destination", "target"]),
    expected: manifestValue(entry, ["blob", "sha", "sourceBlob"]),
  };
}

test("numbered reference manifests support existing donor schemas and reject conflicting pins", () => {
  const sha = "a".repeat(40);
  for (const name of ["SOURCE-MANIFEST.json", "SOURCE-MANIFEST-P002.json", "SOURCE-MANIFEST-P010.json"]) {
    assert.equal(isManifest(name), true);
  }
  for (const name of ["nested/SOURCE-MANIFEST-P002.json", "SOURCE-MANIFEST-P2.json", "SOURCE-MANIFEST-P002.json.bak"]) {
    assert.equal(isManifest(name), false);
  }
  for (const entry of [{ destination: "p", sha }, { destination: "p", blob: sha }, { target: "p", sourceBlob: sha }]) {
    assert.deepEqual(manifestPin(entry), { destination: "p", expected: sha });
  }
  assert.throws(() => manifestPin({ destination: "p", target: "q", sha }), /inconsistent/);
  assert.throws(() => manifestPin({ destination: "p", sha, sourceBlob: "b".repeat(40) }), /inconsistent/);
  assert.throws(() => manifestPin({ destination: "p", sha: null }), /inconsistent/);
  assert.throws(() => manifestPin({ destination: "p" }), /inconsistent/);
});
const trackedFiles = () => execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);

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
      return name === "README.md" || isManifest(name);
    });
    const pins = new Set();
    const manifestFiles = metadata.filter(file => isManifest(file.slice(groupRoot.length)));
    for (const name of requiredManifests.get(group)) {
      assert.ok(manifestFiles.includes(groupRoot + name), `Missing required reference manifest: ${groupRoot + name}`);
    }
    for (const file of manifestFiles) {
      const { files: entries } = JSON.parse(readFileSync(join(root, file), "utf8"));
      assert.ok(Array.isArray(entries) && entries.length > 0);
      for (const entry of entries) {
        const { destination, expected } = manifestPin(entry);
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

test("semicolon-only lint allowance is confined to exact pinned donor fixtures with no app callers", async () => {
  const { default: config } = await import("../../eslint.config.js");
  const scopes = config.filter(entry => entry.rules?.semi === "off");
  assert.equal(scopes.length, 1);
  const scope = scopes[0];
  assert.deepEqual(scope.rules, { semi: "off" });
  const planning = "server/workforce/settings/starter-planning-source/";
  const cash = "server/workforce/settings/starter-evidence-to-cash-source/";
  const pinned = new Map();
  for (const { destination, sha } of JSON.parse(readFileSync(join(root, planning, "SOURCE-MANIFEST.json"), "utf8")).files) {
    assert.ok(destination.startsWith(planning + "source/"));
    pinned.set(destination, sha);
  }
  for (const { destination, gitBlob } of JSON.parse(readFileSync(join(root, cash, "SOURCE-MANIFEST.json"), "utf8")).files) {
    const file = cash + destination.replace(/^\.\//, "");
    assert.ok(file.startsWith(cash + "source/"));
    pinned.set(file, gitBlob);
  }
  assert.equal(scope.files.length, 12);
  for (const file of scope.files) {
    assert.equal(typeof file, "string");
    assert.ok(pinned.has(file), file);
    const bytes = readFileSync(join(root, file));
    assert.equal(createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"), pinned.get(file), file);
  }
  for (const file of trackedFiles().filter(file =>
    /^(?:server|client|shared|packages|scripts|plugins)\//.test(file) &&
    /\.(?:[mc]?[tj]sx?|json|sh|ya?ml)$/.test(file) &&
    !file.startsWith(planning) && !file.startsWith(cash))) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /starter-(?:planning|evidence-to-cash)-source/, file);
  }
});
