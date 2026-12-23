// Prepare, but never activate, a reviewed immutable release in a new clean checkout.
// This command does not migrate, back up, alter app registration, or switch the active release.
// The operator must verify an existing PM2 daemon before invoking its registry CLI.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";

function fail(message) { throw new Error(message); }
function args(argv) {
  const values = {};
  const allowed = ["--candidate", "--active", "--sha", "--pm2-name"];
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (key === "--verify-only" && i === argv.length - 1) { values[key] = true; break; }
    if (!allowed.includes(key) || !argv[i + 1] || values[key]) fail("Specify each required option exactly once");
    values[key] = argv[i + 1];
  }
  if (allowed.some(key => !values[key])) fail("Required: --candidate --active --sha --pm2-name");
  return values;
}
function directory(path) {
  if (!isAbsolute(path)) fail("Release directories must be absolute");
  const resolved = realpathSync(path);
  if (!statSync(resolved).isDirectory()) fail("Release path is not a directory");
  return resolved;
}
function contains(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
}
function readCommand(command, argv, cwd) {
  // Deployment-shell Git overrides must never point inspection at a different index/worktree.
  // Do not let a read-only status/manifest check opportunistically rewrite the candidate index.
  const git = command === "git";
  const env = git ? {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  } : process.env;
  const commandArgs = git ? ["-c", "core.fsmonitor=false", "-c", "core.ignoreStat=false", ...argv] : argv;
  const result = spawnSync(command, commandArgs, { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) fail(`Read-only ${command} inspection failed`);
  return result.stdout;
}
function buildCommand(command, argv, cwd) {
  // A clean candidate has no app .env. Do not send database/provider/backup secrets
  // or inherited PM2 process configuration to package scripts.
  const allow = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "TERM", "CI",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "npm_config_cache"];
  const env = Object.fromEntries(allow.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const result = spawnSync(command, argv, { cwd, env, stdio: "inherit" });
  if (result.error || result.status !== 0) fail(`Candidate ${command} build step failed; active release not changed`);
}
function inspectActive(name, active, candidate) {
  let rows;
  try { rows = JSON.parse(readCommand("pm2", ["jlist"], candidate)); } catch { fail("Unable to inspect existing PM2 registration"); }
  if (!Array.isArray(rows)) fail("Unexpected PM2 registry response");
  // The selected app is not the only process whose runtime must be preserved.
  // Refuse ambiguity rather than assuming a malformed/stale registration is unrelated.
  const registered = rows.map(row => {
    try {
      if (typeof row?.name !== "string" || !row.name ||
          typeof row.pm2_env?.pm_cwd !== "string" || !isAbsolute(row.pm2_env.pm_cwd) ||
          typeof row.pm2_env?.pm_exec_path !== "string" || !isAbsolute(row.pm2_env.pm_exec_path)) fail("Invalid registration");
      const cwd = directory(row.pm2_env.pm_cwd);
      const executable = realpathSync(row.pm2_env.pm_exec_path);
      if (!statSync(executable).isFile()) fail("Invalid process entry file");
      return { name: row.name, cwd, executable };
    } catch {
      fail("PM2 registry contains a registration whose working directory or entry point cannot be verified");
    }
  });
  const matches = registered.filter(row => row.name === name);
  if (matches.length !== 1 || matches[0].cwd !== active) fail("PM2 registration does not uniquely identify the active release");
  if (registered.some(row => contains(candidate, row.cwd) || contains(row.cwd, candidate) || contains(candidate, row.executable))) {
    fail("Candidate overlaps an existing PM2 registration's working directory or executable");
  }
}
function listFiles(root, folder) {
  const result = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) fail(`Symlink in built artifact: ${path}`);
    if (entry.isDirectory()) result.push(...listFiles(root, path));
    else if (entry.isFile()) result.push(path);
    else fail(`Unexpected artifact type: ${path}`);
  }
  return result;
}

function assertNormalIndex(candidate) {
  const flags = readCommand("git", ["ls-files", "-v", "-z"], candidate).split("\0").filter(Boolean);
  // H is an ordinary cached entry. S is skip-worktree; lowercase marks assume-unchanged.
  // Both can mask actual working-tree edits despite HEAD and status looking clean.
  if (flags.some(entry => !entry.startsWith("H "))) fail("Candidate contains non-normal Git index flags");
  const entries = readCommand("git", ["ls-files", "-s", "-z"], candidate).split("\0").filter(Boolean);
  if (entries.some(entry => /^(?:120000|160000) /.test(entry))) fail("Candidate has tracked symlinks or submodules; use a self-contained release");
}

function artifactFiles(candidate) {
  const files = listFiles(candidate, "dist");
  if (!files.includes(join("dist", "index.js")) || !files.includes(join("dist", "public", "index.html")) ||
      !files.some(path => path.startsWith(join("dist", "roles") + sep) && path.endsWith(".js"))) fail("Candidate lacks server, frontend, or packaged roles");
  // build-server-deps and build-plugin-backend emit ignored JS next to source.
  const generated = readCommand("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", "server", "shared", "plugins"], candidate)
    .split("\0").filter(path => /\.(?:js|mjs|cjs)$/.test(path) && !path.split("/").includes("node_modules"));
  return [...new Set([...files, ...generated, "VERSION"])].sort();
}
function ignoredBuildEntries(candidate, artifacts) {
  // --directory collapses dependency trees and dist into their roots. This catches ignored
  // environment/runtime additions without walking or treating installed dependencies as CI evidence.
  const entries = readCommand("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], candidate)
    .split("\0").filter(Boolean).sort();
  const artifactSet = new Set(artifacts);
  for (const entry of entries) {
    if (entry === "dist/" || /(?:^|\/)node_modules\/$/.test(entry)) {
      const absolute = join(candidate, entry.slice(0, -1));
      if (!lstatSync(absolute).isDirectory() || !contains(candidate, realpathSync(absolute))) fail("Build directory is not a real directory inside the candidate");
    } else if (!artifactSet.has(entry)) {
      fail("Candidate contains an unclassified ignored file or runtime directory");
    }
  }
  return entries;
}

function hashes(candidate, artifacts) {
  return Object.fromEntries(artifacts.map(path => {
    const absolute = join(candidate, path);
    if (!contains(candidate, realpathSync(absolute)) || !lstatSync(absolute).isFile()) fail("Artifact is not a regular file inside the candidate");
    return [path, createHash("sha256").update(readFileSync(absolute)).digest("hex")];
  }));
}

try {
  const input = args(process.argv.slice(2));
  const active = directory(input["--active"]);
  const candidate = directory(input["--candidate"]);
  const sha = input["--sha"];
  const name = input["--pm2-name"];
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) fail("Invalid reviewed SHA or PM2 name");
  if (contains(active, candidate) || contains(candidate, active)) fail("Active and candidate release directories overlap");
  inspectActive(name, active, candidate);
  if (directory(readCommand("git", ["rev-parse", "--show-toplevel"], candidate).trim()) !== candidate) fail("Candidate must be its own checkout root");
  if (readCommand("git", ["rev-parse", "HEAD"], candidate).trim() !== sha) fail("Candidate is not the reviewed commit");
  assertNormalIndex(candidate);
  if (input["--verify-only"]) {
    if (readCommand("git", ["status", "--porcelain", "--untracked-files=all"], candidate).trim() !== "?? release-candidate.json") fail("Candidate source or local files changed");
    const manifestPath = join(candidate, "release-candidate.json");
    if (!lstatSync(manifestPath).isFile()) fail("Candidate manifest must be a regular file");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const artifacts = artifactFiles(candidate);
    const ignored = ignoredBuildEntries(candidate, artifacts);
    if (manifest.schema !== 2 || manifest.commit !== sha || manifest.candidateRelease !== candidate ||
        manifest.activeReleaseAtPreparation !== active || manifest.pm2Name !== name ||
        manifest.version !== readFileSync(join(candidate, "VERSION"), "utf8").trim() ||
        JSON.stringify(manifest.ignoredBuildEntries) !== JSON.stringify(ignored) ||
        JSON.stringify(manifest.artifactSha256) !== JSON.stringify(hashes(candidate, artifacts))) fail("Prepared artifact evidence no longer matches candidate");
    console.log("Candidate hashes verified. No activation was performed.");
    process.exit(0);
  }
  if (readCommand("git", ["status", "--porcelain", "--untracked-files=all"], candidate).trim() ||
      readCommand("git", ["clean", "-ndx"], candidate).trim()) fail("Candidate must be a fresh clean checkout with no ignored or local files");
  buildCommand("npm", ["ci"], candidate);
  buildCommand("npm", ["run", "build"], candidate);
  buildCommand(process.execPath, ["scripts/build-plugin-backend.js"], candidate);
  if (readCommand("git", ["status", "--porcelain", "--untracked-files=all"], candidate).trim() ||
      readCommand("git", ["rev-parse", "HEAD"], candidate).trim() !== sha) fail("Build changed tracked source or produced unclassified local files");
  assertNormalIndex(candidate);
  inspectActive(name, active, candidate); // registry may move while preparing
  const artifacts = artifactFiles(candidate);
  const ignored = ignoredBuildEntries(candidate, artifacts);
  const manifest = {
    schema: 2, commit: sha, version: readFileSync(join(candidate, "VERSION"), "utf8").trim(),
    activeReleaseAtPreparation: active, candidateRelease: candidate, pm2Name: name,
    ignoredBuildEntries: ignored,
    artifactSha256: hashes(candidate, artifacts),
  };
  writeFileSync(join(candidate, "release-candidate.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Candidate prepared and hashed. No backup, migration, app registration change, or activation was performed.");
} catch (error) {
  console.error("Preparation refused: " + (error instanceof Error ? error.message : "unknown error"));
  process.exitCode = 1;
}
