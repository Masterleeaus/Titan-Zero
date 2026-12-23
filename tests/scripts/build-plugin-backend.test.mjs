import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  writeFileSync(npx, '#!/bin/sh\n[ "$1" = esbuild ] || exit 91\ncase "$2" in */fail.ts) exit 42;; esac\ncase "$3" in --outfile=*) printf "export {};\\n" > "${3#--outfile=}";; *) exit 92;; esac\n');
  chmodSync(npx, 0o755);
  function plugin(name, files, manifest = JSON.stringify({ entryPoint: 'entry.ts', displayName: name })) {
    const dir = join(root, 'plugins', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), manifest);
    for (const file of files) writeFileSync(join(dir, file), 'export {};\n');
    return dir;
  }
  function run() {
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'build-plugin-backend.js')], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH }, timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { plugin, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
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
