import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../client/src/', import.meta.url));
const pagesDir = join(root, 'pages');

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

test('every top-level page file is imported by another client source file', () => {
  const pages = readdirSync(pagesDir).filter(name => name.endsWith('.tsx')).map(name => basename(name, '.tsx'));
  const files = sources(root).map(path => ({ path, text: readFileSync(path, 'utf8') }));
  const unwired = pages.filter(page => {
    const own = join(pagesDir, page + '.tsx');
    const importer = new RegExp('pages/' + page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']');
    return !files.some(file => file.path !== own && importer.test(file.text));
  });
  assert.deepEqual(unwired, [], 'Wire these pages into a route or import, or remove them: ' + unwired.join(', '));
});
