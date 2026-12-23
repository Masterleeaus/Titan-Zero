import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/prepare-release-candidate.mjs", import.meta.url));
function fixture(mode = "pass") {
  const top = mkdtempSync(join(tmpdir(), "titan-release-"));
  const active = join(top, "active");
  const candidate = join(top, "candidate");
  const bin = join(top, "bin");
  mkdirSync(active); mkdirSync(candidate); mkdirSync(bin);
  writeFileSync(join(active, "old-asset"), "old release untouched");
  writeFileSync(join(active, ".env"), "CREDENTIAL_ENCRYPTION_KEY=synthetic-existing-key\nDATABASE_URL=synthetic-existing-db\n");
  mkdirSync(join(active, "backups"));
  writeFileSync(join(active, "backups", "prior.dump"), "synthetic pre-existing archive");
  mkdirSync(join(candidate, "scripts"));
  writeFileSync(join(candidate, "VERSION"), "5.4.5\n");
  writeFileSync(join(candidate, ".gitignore"), "dist/\nnode_modules/\n.env\n");
  writeFileSync(join(candidate, "scripts", "build-plugin-backend.js"), "if (['DATABASE_URL','AUTH_DATABASE_URL','BACKUP_DATABASE_URL','CREDENTIAL_ENCRYPTION_KEY','SESSION_SECRET','JWT_SECRET','OPENAI_API_KEY'].some(key=>process.env[key])) process.exit(93); require('fs').writeFileSync('dist/plugin.js', 'plugin');");
  function git(args) { return execFileSync("git", args, { cwd: candidate, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  git(["init"]); git(["add", "."]); git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "fixture"]);
  const sha = git(["rev-parse", "HEAD"]);
  const log = join(top, "calls");
  const pm2 = join(bin, "pm2");
  const npm = join(bin, "npm");
  writeFileSync(pm2, `#!/bin/sh
[ "$1" = jlist ] || exit 90
echo pm2-jlist >> '${log}'
printf '%s' '[{"name":"agentlabs","pm2_env":{"pm_cwd":"${mode === "wrong-registry" ? candidate : active}","pm_exec_path":"${active}/old-asset"}}]'
`);
  writeFileSync(npm, `#!/bin/sh
echo "npm $*" >> '${log}'
[ -z "$DATABASE_URL$AUTH_DATABASE_URL$BACKUP_DATABASE_URL$OPENAI_API_KEY$JWT_SECRET$SESSION_SECRET$CREDENTIAL_ENCRYPTION_KEY" ] || exit 93
if [ "$1 $2" = "run build" ]; then
  ${mode === "fail-build" ? "exit 4" : ""}
  mkdir -p dist/public dist/roles
  printf server > dist/index.js
  printf frontend > dist/public/index.html
  printf role > dist/roles/role.js
  ${mode === "ignored-output" ? "printf fixture > .env" : ""}
fi
`);
  chmodSync(pm2, 0o755); chmodSync(npm, 0o755);
  return { top, active, candidate, bin, sha, log };
}
function run(f, overrides = {}) {
  return spawnSync(process.execPath, [script, "--candidate", overrides.candidate ?? f.candidate, "--active", f.active, "--sha", overrides.sha ?? f.sha, "--pm2-name", "agentlabs", ...(overrides.verify ? ["--verify-only"] : [])], {
    encoding: "utf8", env: { ...process.env, PATH: f.bin + ":" + process.env.PATH, DATABASE_URL: "not-for-build", AUTH_DATABASE_URL: "not-for-build", BACKUP_DATABASE_URL: "not-for-build", OPENAI_API_KEY: "not-for-build", JWT_SECRET: "not-for-build", SESSION_SECRET: "not-for-build", CREDENTIAL_ENCRYPTION_KEY: "not-for-build", ...overrides.env },
  });
}
function calls(f) { return existsSync(f.log) ? readFileSync(f.log, "utf8") : ""; }
function cleanup(f) { rmSync(f.top, { recursive: true, force: true }); }

test("prepares only a distinct clean reviewed checkout and hashes built assets with no activation", () => {
  const f = fixture();
  try {
    const r = run(f);
    assert.equal(r.status, 0, r.stderr);
    const manifest = JSON.parse(readFileSync(join(f.candidate, "release-candidate.json"), "utf8"));
    assert.equal(manifest.commit, f.sha);
    assert.equal(manifest.version, "5.4.5");
    assert.equal(manifest.activeReleaseAtPreparation, f.active);
    assert.equal(manifest.artifactSha256["dist/public/index.html"], createHash("sha256").update("frontend").digest("hex"));
    assert.equal(readFileSync(join(f.active, "old-asset"), "utf8"), "old release untouched");
    assert.equal(readFileSync(join(f.active, ".env"), "utf8"), "CREDENTIAL_ENCRYPTION_KEY=synthetic-existing-key\nDATABASE_URL=synthetic-existing-db\n");
    assert.equal(readFileSync(join(f.active, "backups", "prior.dump"), "utf8"), "synthetic pre-existing archive");
    assert.equal(existsSync(join(f.candidate, ".env")), false);
    assert.equal(existsSync(join(f.candidate, "backups")), false);
    assert.doesNotMatch(JSON.stringify(manifest), /synthetic-existing-key|synthetic-existing-db|not-for-build/);
    assert.deepEqual(calls(f).trim().split("\n"), ["pm2-jlist", "npm ci", "npm run build", "pm2-jlist"]);
    assert.match(r.stdout, /No backup, migration, app registration change, or activation/);
    const verified = run(f, { verify: true });
    assert.equal(verified.status, 0, verified.stderr);
    writeFileSync(join(f.candidate, "dist", "public", "index.html"), "tampered");
    const denied = run(f, { verify: true });
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /evidence no longer matches/);
  } finally { cleanup(f); }
});

test("rejects active overlap, wrong reviewed SHA, dirty/ignored files and wrong PM2 cwd before builds", () => {
  for (const mode of ["overlap", "wrong-sha", "ignored", "dirty", "symlink", "wrong-registry"]) {
    const f = fixture(mode);
    try {
      const overrides = {};
      if (mode === "overlap") overrides.candidate = f.active;
      if (mode === "wrong-sha") overrides.sha = "0".repeat(40);
      if (mode === "ignored") writeFileSync(join(f.candidate, ".env"), "secret-do-not-load");
      if (mode === "dirty") writeFileSync(join(f.candidate, "VERSION"), "changed");
      if (mode === "symlink") symlinkSync(f.active, join(f.candidate, "dist"), "dir");
      const r = run(f, overrides);
      assert.notEqual(r.status, 0, mode);
      assert.doesNotMatch(calls(f), /npm/);
      assert.equal(existsSync(join(f.candidate, "release-candidate.json")), false);
      assert.equal(readFileSync(join(f.active, "old-asset"), "utf8"), "old release untouched");
    } finally { cleanup(f); }
  }
});
test("build failure publishes no candidate manifest or activation and preserves old assets", () => {
  const f = fixture("fail-build");
  try {
    const r = run(f);
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(join(f.candidate, "release-candidate.json")), false);
    assert.equal(readFileSync(join(f.active, "old-asset"), "utf8"), "old release untouched");
    assert.doesNotMatch(calls(f), /restart|start|migrate|pg_dump/);
  } finally { cleanup(f); }
});
test("runtime container carries the reviewed VERSION file", () => {
  const docker = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
  assert.match(docker, /COPY --from=build \/app\/VERSION \.\/VERSION/);
});

test("verify-only refuses ignored environment or dependency-root additions after preparation", () => {
  const f = fixture();
  try {
    assert.equal(run(f).status, 0);
    writeFileSync(join(f.candidate, ".env"), "SYNTHETIC_NOT_A_REAL_SECRET=fixture");
    const refused = run(f, { verify: true });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /unclassified ignored/);
    rmSync(join(f.candidate, ".env"));
    mkdirSync(join(f.candidate, "node_modules"));
    writeFileSync(join(f.candidate, "node_modules", "unexpected"), "fixture");
    assert.notEqual(run(f, { verify: true }).status, 0, "new dependency root not in preparation inventory");
  } finally { cleanup(f); }
});

test("prep refuses altered build source hidden by assume-unchanged; verify refuses skip-worktree", () => {
  const f = fixture();
  try {
    execFileSync("git", ["update-index", "--assume-unchanged", "scripts/build-plugin-backend.js"], { cwd: f.candidate });
    writeFileSync(join(f.candidate, "scripts", "build-plugin-backend.js"), "require('fs').writeFileSync('dist/plugin.js','ALTERED');");
    assert.notEqual(run(f).status, 0);
    assert.doesNotMatch(calls(f), /npm/);
  } finally { cleanup(f); }
  const g = fixture();
  try {
    assert.equal(run(g).status, 0);
    execFileSync("git", ["update-index", "--skip-worktree", "scripts/build-plugin-backend.js"], { cwd: g.candidate });
    writeFileSync(join(g.candidate, "scripts", "build-plugin-backend.js"), "// ALTERED");
    const result = run(g, { verify: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /non-normal Git index flags/);
  } finally { cleanup(g); }
});

test("inherited alternate index cannot mask modified tracked source", () => {
  const f = fixture();
  try {
    const alternate = join(f.top, "alternate-index");
    writeFileSync(alternate, readFileSync(join(f.candidate, ".git", "index")));
    execFileSync("git", ["update-index", "--assume-unchanged", "scripts/build-plugin-backend.js"], {
      cwd: f.candidate, env: { ...process.env, GIT_INDEX_FILE: alternate },
    });
    writeFileSync(join(f.candidate, "scripts", "build-plugin-backend.js"), "// ALTERED");
    const result = run(f, { env: { GIT_INDEX_FILE: alternate } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /fresh clean checkout/);
    assert.doesNotMatch(calls(f), /npm/);
  } finally { cleanup(f); }
});

test("a build producing ignored runtime data cannot publish a release evidence manifest", () => {
  const f = fixture("ignored-output");
  try {
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unclassified ignored/);
    assert.equal(existsSync(join(f.candidate, "release-candidate.json")), false);
    assert.equal(readFileSync(join(f.active, "old-asset"), "utf8"), "old release untouched");
  } finally { cleanup(f); }
});

test("rejects overlap with any registered PM2 process, including an unrelated name or entry path", () => {
  for (const mode of ["cwd", "entry", "unknown"]) {
    const f = fixture();
    try {
      const other = mode === "cwd" ? { pm_cwd: f.candidate, pm_exec_path: join(f.active, "old-asset") } :
        mode === "entry" ? { pm_cwd: f.active, pm_exec_path: join(f.candidate, "VERSION") } :
        { pm_cwd: f.active };
      const data = JSON.stringify([
        { name: "agentlabs", pm2_env: { pm_cwd: f.active, pm_exec_path: join(f.active, "old-asset") } },
        { name: "another-app", pm2_env: other },
      ]);
      const pm2 = join(f.bin, "pm2");
      writeFileSync(pm2, `#!/bin/sh
echo pm2-jlist >> '${f.log}'
printf '%s' '${data}'
`);
      chmodSync(pm2, 0o755);
      const result = run(f);
      assert.notEqual(result.status, 0, mode);
      assert.match(result.stderr, mode === "unknown" ? /cannot be verified/ : /overlaps an existing PM2 registration/);
      assert.doesNotMatch(calls(f), /npm/);
      assert.equal(existsSync(join(f.candidate, "release-candidate.json")), false);
    } finally { cleanup(f); }
  }
});
