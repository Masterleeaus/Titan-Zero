import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeMigrationResults } from '../../scripts/migration-result-summary.mjs';

const attempt = file => '📄 Applying: ' + file + ' (2 statements)';
const marker = (file, status) => '__MIGRATION_RESULT__:' + JSON.stringify({ file, statements: 2, durationMs: 3, status });

test('only committed result markers count, not attempted or failed files', () => {
  const output = [
    '📄 Applying: first.sql (2 statements)', marker('first.sql', 'applied'),
    '📄 Applying: second.sql (2 statements)', marker('second.sql', 'failed'),
    '📄 Applying: third.sql (2 statements)',
  ].join('\n');
  assert.deepEqual(summarizeMigrationResults(output), { attempted: 3, applied: 1, failed: 1 });
});

test('successful result markers are counted exactly; non-marker output never counts', () => {
  assert.deepEqual(summarizeMigrationResults([attempt('a.sql'), marker('a.sql', 'applied'), attempt('b.sql'), marker('b.sql', 'applied')].join('\r\n')), { attempted: 2, applied: 2, failed: 0 });
  assert.deepEqual(summarizeMigrationResults(attempt('a.sql')), { attempted: 1, applied: 0, failed: 0 });
});

test('malformed and duplicate marker evidence is rejected instead of reporting a committed count', () => {
  for (const invalid of [
    '__MIGRATION_RESULT__:{',
    marker('a.sql', 'applied') + '\n' + marker('a.sql', 'applied'),
    marker('a.sql', 'applied') + '\n' + marker('a.sql', 'failed'),
    marker('a.sql', 'unknown'), marker('../a.sql', 'applied'),
    '__MIGRATION_RESULT__:{"file":"a.sql","status":"applied"}',
  ]) assert.throws(() => summarizeMigrationResults(attempt('a.sql') + '\n' + invalid), /Invalid/);
  assert.throws(() => summarizeMigrationResults(marker('a.sql', 'applied')), /does not match/);
  assert.throws(() => summarizeMigrationResults([attempt('a.sql'), attempt('a.sql')].join('\n')), /Duplicate/);
});
