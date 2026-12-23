/**
 * Operator script for #1358: copy one company's old CRM leads into the native Lead Inbox.
 *
 *   node --experimental-transform-types scripts/import-crm-leads.ts --company <uuid>           # dry run, writes nothing
 *   node --experimental-transform-types scripts/import-crm-leads.ts --company <uuid> --apply   # copy
 *   node --experimental-transform-types scripts/import-crm-leads.ts --company <uuid> --undo    # remove untriaged copies
 *
 * Uses DATABASE_URL. Prints a JSON report. Leads with no company are counted, never copied.
 */
import pg from 'pg';
import { createPostgresLeadInboxStore } from '../server/connectors/leads/intake-lead-pg.ts';
import { importCrmLeads, undoCrmImport } from '../server/connectors/leads/crm-lead-import.ts';

export function parseArgs(argv: string[]): { companyId: string; mode: 'dry-run' | 'apply' | 'undo' } {
  const at = argv.indexOf('--company');
  const companyId = at >= 0 ? argv[at + 1] ?? '' : '';
  const apply = argv.includes('--apply');
  const undo = argv.includes('--undo');
  if (apply && undo) throw new Error('Choose --apply or --undo, not both.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)) throw new Error('Pass --company <company uuid>.');
  return { companyId: companyId.toLowerCase(), mode: undo ? 'undo' : apply ? 'apply' : 'dry-run' };
}

async function main() {
  const { companyId, mode } = parseArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const result = mode === 'undo'
      ? await undoCrmImport(pool, companyId)
      : await importCrmLeads({ legacy: pool, store: createPostgresLeadInboxStore({ pool }), companyId, apply: mode === 'apply' });
    console.log(JSON.stringify({ mode, ...result }, null, 2));
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
