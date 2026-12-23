import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const compiler = fileURLToPath(new URL('../../scripts/build-plugin-backend.js', import.meta.url));
const skip = process.platform === 'win32';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tz-plugin-compiler-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  copyFileSync(compiler, join(root, 'scripts', 'build-plugin-backend.js'));
  const npx = join(bin, 'npx');
  // The actual compiler invokes this offline stand-in. It deliberately fails
  // only fail.ts and writes the expected output file for other input files.
  writeFileSync(npx, '#!/bin/sh\n[ "$1" = esbuild ] || exit 91\ncase "$2" in */fail.ts) exit 42;; */no-output.ts) exit 0;; esac\ncase "$3" in --outfile=*) printf "export {};\\n" > "${3#--outfile=}";; *) exit 92;; esac\n');
  chmodSync(npx, 0o755);
  function plugin(name, files, manifest = JSON.stringify({ entryPoint: 'entry.ts', displayName: name })) {
    const dir = join(root, 'plugins', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), manifest);
    for (const file of files) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), 'export {};\n');
    }
    return dir;
  }
  function run(targets = []) {
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'build-plugin-backend.js'), ...targets], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH }, timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { root, plugin, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('compiler returns nonzero and does not claim a partially failed plugin as built', { skip }, () => {
  const f = fixture();
  try {
    const partial = f.plugin('partial', ['entry.ts', 'fail.ts']);
    const good = f.plugin('good', ['entry.ts']);
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /Built 1 plugin\(s\)/);
    assert.match(result.stdout, /1 error\(s\)/);
    assert.doesNotMatch(result.stdout, /partial compiled/);
    assert.match(result.stderr, /fail\.ts/);
    assert.equal(existsSync(join(partial, 'fail.js')), false);
    assert.equal(existsSync(join(good, 'entry.js')), true);
  } finally { f.cleanup(); }
});

test('compiler returns nonzero for a malformed plugin manifest', { skip }, () => {
  const f = fixture();
  try {
    f.plugin('bad-manifest', ['entry.ts'], '{');
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /Built 0 plugin\(s\)/);
    assert.match(result.stderr, /Error building bad-manifest/);
  } finally { f.cleanup(); }
});

test('successful plugin compilation retains zero exit and truthful success count', { skip }, () => {
  const f = fixture();
  try {
    const dir = f.plugin('good', ['entry.ts']);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Built 1 plugin\(s\)/);
    assert.equal(existsSync(join(dir, 'entry.js')), true);
  } finally { f.cleanup(); }
});

test('absent plugin directory remains an intentional no-op', { skip }, () => {
  const f = fixture();
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No plugins directory found/);
  } finally { f.cleanup(); }
});

for (const [label, entryPoint, files] of [
  ['missing entry', 'entry.ts', ['helper.ts']],
  ['empty plugin', 'entry.ts', []],
  ['excluded frontend entry', 'frontend/entry.ts', ['frontend/entry.ts', 'helper.ts']],
  ['outside entry', '../other/entry.ts', ['helper.ts']],
  ['declaration entry', 'entry.d.ts', ['entry.d.ts', 'helper.ts']],
]) {
  test('compiler refuses ' + label, { skip }, () => {
    const f = fixture();
    try {
      f.plugin('other', ['entry.ts']);
      f.plugin('invalid', files, JSON.stringify({ entryPoint, displayName: 'invalid' }));
      const result = f.run();
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /entryPoint/);
      assert.match(result.stdout, /Built 1 plugin\(s\)/);
      assert.doesNotMatch(result.stdout, /invalid compiled/);
    } finally { f.cleanup(); }
  });
}

test('compiler refuses a symlinked TypeScript entry', { skip }, () => {
  const f = fixture();
  try {
    const other = f.plugin('other', ['entry.ts']);
    const dir = f.plugin('linked', ['helper.ts']);
    symlinkSync(join(other, 'entry.ts'), join(dir, 'entry.ts'));
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /entryPoint/);
    assert.equal(existsSync(join(dir, 'entry.js')), false);
  } finally { f.cleanup(); }
});

test('nested relative entry compiles and non-TypeScript plugin remains skipped', { skip }, () => {
  const f = fixture();
  try {
    const dir = f.plugin('nested', ['backend/entry.ts'], JSON.stringify({ entryPoint: './backend/entry.ts' }));
    f.plugin('native-js', [], JSON.stringify({ entryPoint: 'entry.js' }));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Built 1 plugin\(s\)/);
    assert.equal(existsSync(join(dir, 'backend', 'entry.js')), true);
  } finally { f.cleanup(); }
});

test('compiler refuses successful subprocess without a generated entry file', { skip }, () => {
  const f = fixture();
  try {
    const dir = f.plugin('no-output', ['no-output.ts'], JSON.stringify({ entryPoint: 'no-output.ts' }));
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(existsSync(join(dir, 'no-output.js')), false);
  } finally { f.cleanup(); }
});

test('compiler refuses existing output symlink without modifying its target', { skip }, () => {
  const f = fixture();
  try {
    const other = f.plugin('other', [], JSON.stringify({ entryPoint: 'entry.js' }));
    const target = join(other, 'entry.js');
    writeFileSync(target, 'preserved');
    const dir = f.plugin('linked-output', ['entry.ts']);
    symlinkSync(target, join(dir, 'entry.js'));
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /output is a symbolic link/);
    assert.equal(readFileSync(target, 'utf8'), 'preserved');
  } finally { f.cleanup(); }
});


test('explicit target refuses an absent plugins directory', { skip }, () => {
  const f = fixture();
  try {
    const result = f.run(['missing']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /requested plugin/i);
  } finally { f.cleanup(); }
});

test('explicit target refuses an empty plugins directory', { skip }, () => {
  const f = fixture();
  try {
    mkdirSync(join(f.root, 'plugins'));
    const result = f.run(['missing']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /requested plugin/i);
  } finally { f.cleanup(); }
});

test('mixed valid and unknown targets fail before compiling any plugin', { skip }, () => {
  const f = fixture();
  try {
    const dir = f.plugin('good', ['entry.ts']);
    const result = f.run(['good', 'typo']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /requested plugin/i);
    assert.equal(existsSync(join(dir, 'entry.js')), false);
  } finally { f.cleanup(); }
});

test('explicit valid target builds only the requested plugin', { skip }, () => {
  const f = fixture();
  try {
    const good = f.plugin('good', ['entry.ts']);
    const other = f.plugin('other', ['entry.ts']);
    const result = f.run(['good']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(good, 'entry.js')), true);
    assert.equal(existsSync(join(other, 'entry.js')), false);
  } finally { f.cleanup(); }
});
