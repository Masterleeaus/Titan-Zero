// Webhook secret files must never be tracked by git (issue #2).
// Dependency-free. Checks the git index, .gitignore, the loaders' env-first order, and that the PR secret scan is wired.
// Run: node --test tests/security/webhook-secret-files.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const SECRET_FILES = ['.appointment-webhook-secret', '.rag-webhook-secret'];

// Only a tree with no .git at all (for example an extracted ZIP) skips the index check. Inside a checkout,
// any git failure fails the test, so a broken enumeration can't silently turn the check off.
export function trackedFiles(root = ROOT, run = execFileSync) {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  return run('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

test('the index check skips only outside a git checkout and fails closed inside one', () => {
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'no-git-'));
  try {
    assert.equal(trackedFiles(extracted, () => { throw new Error('git must not run'); }), null);
  } finally {
    fs.rmSync(extracted, { recursive: true, force: true });
  }
  assert.throws(() => trackedFiles(ROOT, () => { const e = new Error('exit 7'); e.status = 7; throw e; }), /exit 7/);
  assert.deepEqual(trackedFiles(ROOT, () => 'a.txt\0dir/.rag-webhook-secret\0'), ['a.txt', 'dir/.rag-webhook-secret']);
});

test('no webhook secret file is tracked by git', (t) => {
  const tracked = trackedFiles();
  if (tracked === null) return t.skip('not a git checkout');
  // Secret dotfiles only (for example .rag-webhook-secret), not any source file whose name contains the phrase.
  const leaked = tracked.filter((f) => SECRET_FILES.includes(path.basename(f)) || /^\.[\w-]*webhook-secret$/i.test(path.basename(f)));
  assert.deepEqual(leaked, []);
});

test('.gitignore blocks both secret files', () => {
  const lines = read('.gitignore').split('\n').map((l) => l.trim());
  for (const f of SECRET_FILES) assert.ok(lines.includes(f), `${f} is not in .gitignore`);
});

test('appointment and RAG loaders read the environment before any file', () => {
  const appt = read('server/services/appointment-elevenlabs-tool.ts');
  assert.match(appt, /env\.APPOINTMENT_WEBHOOK_SECRET\b[\s\S]{0,80}return env\.APPOINTMENT_WEBHOOK_SECRET/);
  const rag = read('server/services/rag-webhook-secret.ts');
  const envIdx = rag.indexOf('env.RAG_WEBHOOK_SECRET');
  const fileIdx = rag.indexOf('secretPath', envIdx);
  assert.ok(envIdx >= 0 && fileIdx > envIdx, 'RAG loader must check RAG_WEBHOOK_SECRET before the secret file');
  assert.doesNotMatch(rag, /writeFileSync/, 'RAG loader must never write a secret to disk');
  assert.doesNotMatch(rag, /JWT_SECRET/, 'RAG loader must never derive its secret from JWT_SECRET');
});

test('the PR secret scan (gitleaks) is a gating job in pr-checks', () => {
  const wf = read('.github/workflows/pr-checks.yml');
  assert.match(wf, /secret-scan:/);
  assert.match(wf, /gitleaks"? detect[\s\S]*--exit-code 1/);
});
