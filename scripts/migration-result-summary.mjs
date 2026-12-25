// Structured migration results are emitted only after a file commits or fails.
const PREFIX = '__MIGRATION_RESULT__:';

export function summarizeMigrationResults(output) {
  const records = new Map();
  const attempts = new Map();
  for (const line of output.split(/\r?\n/)) {
    const attempt = /^📄 Applying: ([a-zA-Z0-9_-]+\.sql) \((\d+) statements\)$/.exec(line);
    if (attempt) {
      if (attempts.has(attempt[1])) throw new Error('Duplicate migration attempt');
      attempts.set(attempt[1], Number(attempt[2]));
      continue;
    }
    if (!line.startsWith(PREFIX)) continue;
    let record;
    try { record = JSON.parse(line.slice(PREFIX.length)); }
    catch { throw new Error('Invalid migration result marker'); }
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        typeof record.file !== 'string' || !/^[a-zA-Z0-9_-]+\.sql$/.test(record.file) ||
        !Number.isInteger(record.statements) || record.statements < 0 ||
        !Number.isFinite(record.durationMs) || record.durationMs < 0 ||
        !['applied', 'failed'].includes(record.status) || records.has(record.file)) {
      throw new Error('Invalid or duplicate migration result marker');
    }
    records.set(record.file, record);
  }
  for (const record of records.values()) {
    if (attempts.get(record.file) !== record.statements) throw new Error('Migration result does not match an attempt');
  }
  return {
    attempted: attempts.size,
    applied: [...records.values()].filter(record => record.status === 'applied').length,
    failed: [...records.values()].filter(record => record.status === 'failed').length,
  };
}
