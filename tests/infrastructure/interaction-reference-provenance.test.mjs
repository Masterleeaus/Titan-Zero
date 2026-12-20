import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'packages/field-interaction-engine/SOURCE-MANIFEST.json'), 'utf8'));
const prefix = 'Workforce-Source/port/assistant/field-interaction-engine-e74cfa4/';

test('reference-only Interaction Engine originals retain every pinned Git blob', () => {
  assert.equal(manifest.revision, 'e74cfa4523de1fc33fa7c7b867cc90accecc2923');
  assert.equal(manifest.files.length, 38);
  assert.equal(new Set(manifest.files.map(f => f.destination)).size, 38);
  assert.equal(existsSync(join(root, 'packages/field-interaction-engine/source')), false);
  for (const entry of manifest.files) {
    assert.ok(entry.destination.startsWith(prefix));
    assert.ok(!entry.destination.split('/').includes('..'));
    const bytes = readFileSync(join(root, entry.destination));
    const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(sha, entry.blob, entry.destination);
  }
});

test('native application source must not reference the historical Interaction Engine archive', () => {
  function check(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) { check(path); continue; }
      if (!item.isFile() || !/\.(?:[cm]?[jt]sx?)$/.test(item.name)) continue;
      const source = readFileSync(path, 'utf8');
      assert.doesNotMatch(source, /field-interaction-engine|Workforce-Source[\\\\/]port[\\\\/]assistant[\\\\/]field-interaction-engine/, path);
    }
  }
  for (const dir of ['server', 'shared', 'client/src']) check(join(root, dir));
});
