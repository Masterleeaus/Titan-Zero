import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Import-presence guard only: a page imported somewhere is not proof that a route reaches it.
const root = fileURLToPath(new URL('../../client/src/', import.meta.url));
const pagesDir = join(root, 'pages');

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** Literal module specifiers from import/export declarations and import() calls. Comments are ignored. */
export function moduleSpecifiers(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) found.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Resolve '@/…' and relative specifiers to an absolute path without extension. */
export function resolveSpecifier(fromPath, specifier, srcRoot = root) {
  let target;
  if (specifier.startsWith('@/')) target = join(srcRoot, specifier.slice(2));
  else if (specifier.startsWith('./') || specifier.startsWith('../')) target = resolve(dirname(fromPath), specifier);
  else return null;
  const ext = extname(target);
  return ['.ts', '.tsx', '.js', '.jsx'].includes(ext) ? target.slice(0, -ext.length) : target;
}

export function unwiredPages(srcRoot = root) {
  const dir = join(srcRoot, 'pages');
  const pages = readdirSync(dir).filter(name => name.endsWith('.tsx')).map(name => join(dir, name.slice(0, -4)));
  const imported = new Set();
  for (const path of sources(srcRoot)) {
    for (const spec of moduleSpecifiers(path, readFileSync(path, 'utf8'))) {
      const target = resolveSpecifier(path, spec, srcRoot);
      if (target && target !== path.replace(/\.(ts|tsx)$/, '')) imported.add(target);
    }
  }
  return pages.filter(page => !imported.has(page)).map(page => page.slice(dir.length + 1)).sort();
}

test('every active top-level page is wired and retired calendar remains unwired', () => {
  const unwired = unwiredPages();
  // #1351: the old secondary calendar remains as historical source only. Do not
  // import/mount it again; LegacyAppointmentHistoryPage is the active replacement.
  assert.ok(unwired.includes('AppointmentsPage'), 'Retired secondary-calendar source must remain unwired');
  const unexpected = unwired.filter(page => page !== 'AppointmentsPage');
  assert.deepEqual(unexpected, [], 'Wire these active pages into a route or import, or remove them: ' + unexpected.join(', '));
});

test('comments do not count as imports, and explicit extensions and relative paths do', () => {
  const at = join(root, 'App.tsx');
  assert.deepEqual(moduleSpecifiers(at, '// TODO import "@/pages/Example"\n/* import("@/pages/Other") */\nconst s = "@/pages/Third";'), []);
  const specs = moduleSpecifiers(at, 'import Page from "./pages/Example.tsx";\nexport { X } from "@/pages/Other";\nconst Lazy = lazy(() => import("@/pages/Third"));');
  assert.deepEqual(specs, ['./pages/Example.tsx', '@/pages/Other', '@/pages/Third']);
  assert.deepEqual(specs.map(s => resolveSpecifier(at, s)), ['Example', 'Other', 'Third'].map(n => join(pagesDir, n)));
  assert.equal(resolveSpecifier(join(root, 'components', 'x.tsx'), '../pages/Example'), join(pagesDir, 'Example'));
  assert.equal(resolveSpecifier(at, 'wouter'), null);
});
