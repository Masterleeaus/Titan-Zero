/**
 * Safe incremental database migration runner.
 *
 * Applies migrations in order:
 *   - 0001_add_missing_columns.sql   — ADD COLUMN IF NOT EXISTS for missing agent/call columns
 *   - 0002_add_google_sheets_credentials.sql — CREATE TABLE IF NOT EXISTS for Google Sheets OAuth
 *   - 0017_user_company_memberships.sql — user to company membership table (issue #130)
 *
 * Usage:  node scripts/run-safe-migration.mjs
 *         node scripts/run-safe-migration.mjs --dry-run   (prints the ordered list; no DB needed)
 *
 * Requirements:
 *   - DATABASE_URL environment variable must be set (or a .env file in the
 *     project root with DATABASE_URL=...)
 *   - The target database must already have the base schema applied
 *     (either via `npm run db:push` on a fresh install, or via the
 *     migrations/0000_damp_spectrum.sql file)
 *
 * All migrations are idempotent (IF NOT EXISTS) — safe to re-run.
 */

import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { replayableReceiptEvidence0079 } from './migration-0079-replay.mjs';
import { ownerSafeBudgetPool0076 } from './migration-0076-force-rls.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

// Load .env if present (before importing pg so DATABASE_URL is populated)
const envPath = resolve(rootDir, '.env');
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

// --dry-run: check the files and print the ordered list. No DATABASE_URL and no connection needed.
const dryRun = process.argv.includes('--dry-run');

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl && !dryRun) {
  console.error('❌ DATABASE_URL environment variable is not set.');
  console.error('   Set it in your environment or in a .env file at the project root.');
  process.exit(1);
}

// Each entry names a file in migrations/ and whether it is required.
//   required: true  - a missing file exits 1 before any database work.
//   required: false - a missing file prints a loud warning and is skipped.
//
// 008 and 009 are REQUIRED. They create the Custom Voice Engine (ve_*) tables and the
// leads / ve_sessions / ve_voice_agents columns those tables use. Both files are committed.
const MIGRATIONS = [
  { file: '0001_add_missing_columns.sql', required: true },
  { file: '0002_add_google_sheets_credentials.sql', required: true },
  { file: '0003_campaign_contact_retry.sql', required: true },
  { file: '0004_add_missing_tables.sql', required: true },
  { file: '0005_add_missing_agent_messaging_columns.sql', required: true },
  { file: '0006_add_default_campaign_type.sql', required: true },
  { file: '0007_add_external_fonoster_phone_id.sql', required: true },
  { file: '008_add_ve_session_id_and_voice_engine_tables.sql', required: true },
  { file: '009_fix_ve_session_id_and_all_missing_columns.sql', required: true },
  { file: '0010_add_yookassa_columns.sql', required: true },
  { file: '0010a_inbox.sql', required: true },
  { file: '0011_inbox_channels_and_providers.sql', required: true },
  { file: '0010b_approvals.sql', required: true },
  { file: '0013_approvals_revoked_status.sql', required: true },
  { file: '0010c_chatbot.sql', required: true },
  { file: '0014_workforce_tool_tables.sql', required: true },
  { file: '0015_company_quiet_hours.sql', required: true },
  { file: '0016_chatbot_reminder_pipeline.sql', required: true },
  { file: '0017_user_company_memberships.sql', required: true },
  { file: '0018a_desk_app_role.sql', required: true },
  { file: '0020_scheduled_booking_mirror.sql', required: true },
  { file: '0023_marketing_tables_tenant_rls.sql', required: true },
  { file: '0024_inbox_tenant_rls.sql', required: true },
  { file: '0025_central_link_nonces.sql', required: true },
  { file: '0026_website_widgets_company_id.sql', required: true },
  { file: '0027_comms_suppressions.sql', required: true },
  { file: '0030_tzfd_site_connections.sql', required: true },
  // Issues #127, #566 to #579: RLS on company-scoped tables (owner decision 2026-12-13).
  { file: '0031_tenant_rls_company_tables.sql', required: true },
  // Issue #553: durable contact consent for the pre-send gate.
  { file: '0033_comms_consent_events.sql', required: true },
  // Issues #351, #353: connector settings, sealed credentials, admin state and OAuth connects.
  { file: '0034_connectors.sql', required: true },
  // Issue #361: per-company follow-up schedules.
  { file: '0035_follow_up_schedules.sql', required: true },
  // Issue #359: Zapier, Make and n8n bridges, and the company lead inbox.
  { file: '0036_bridges_and_intake_leads.sql', required: true },
  // Issue #358: lead origin and same-customer link.
  { file: '0037_intake_lead_origin.sql', required: true },
  // Issue #471: Front Desk hosted plan level per company (tzfd-entitlements/1).
  { file: '0038_tzfd_company_plans.sql', required: true },
  // Issue #471: drop the Central sign-in tables (stops if a verified Central link is still on record).
  { file: '0039_drop_central_signin.sql', required: true },
  // Issue #471 phase 2: copy users.company_id into memberships before sign-in reads them.
  { file: '0040_backfill_user_company_memberships.sql', required: true },
  // Front Desk issue #542: Free hosted AI spending cap (ledger, receipts, kill switch).
  { file: '0041_tzfd_free_ai_budget.sql', required: true },
  // Issue #471 phase 3: company invitations and explicit membership roles.
  { file: '0041_company_invitations.sql', required: true },
  // Issues #471/#629: canonical company registry and tenant RLS for auth records.
  { file: '0041a_company_registry.sql', required: true },
  // Issue #471 phase 4: optional two-step login (authenticator app and backup codes).
  { file: '0042_user_two_step.sql', required: true },
  // Issue #629: create and protect the canonical customer/property tables.
  { file: '0044_clients_properties.sql', required: true },
  // #251/#629: make the existing audit receipt tenant scope explicit on legacy installs.
  { file: '0044a_audit_company_scope.sql', required: true },
  // Issue #629: one company-owned service catalogue for quoting and scheduling.
  { file: '0046_business_services.sql', required: true },
  // Issue #629: canonical quote and work-order persistence.
  { file: '0047_quote_job_foundation.sql', required: true },
  // Issue #629: service invoicing and append-only receipt ledger.
  { file: '0048_service_invoices.sql', required: true },
  // Issue #629: canonical field visits, assignment and completion guards.
  { file: '0049_job_visits.sql', required: true },
  // Issue #629: current membership and atomic business audit authority.
  { file: '0050_business_api_authority.sql', required: true },
  { file: '0051_quote_price_snapshots.sql', required: true },
  // Issue #630: booking tables (calendars, appointments, reminders, settings), repeat-request ledger and holds.
  { file: '0052_chatbot_booking_tables.sql', required: true },
  // Issue #630: each booking keeps the catalogue service and version that priced it (for the #668 quote handoff).
  { file: '0053_chatbot_booking_service_link.sql', required: true },
  // Issue #630: retain the verified booking snapshot through quote and visit conversion.
  { file: '0054_booking_quote_link.sql', required: true },
  // Issue #696: columns, tables and indexes the app reads that no earlier migration created on a fresh
  // database, plus row-level security for the sign-in tables that 0031 skipped because they had no company_id.
  { file: '0055_fresh_install_schema_parity.sql', required: true },
  // Issue #630: staff weekly hours and time off.
  { file: '0056_chatbot_booking_staff_hours.sql', required: true },
  // Issue #710: durable priced model reservation/settlement ledger.
  { file: '0057_workforce_model_budget.sql', required: true },
  // Issue #613: immutable Smart Task definitions and durable run checkpoints.
  { file: '0058_smart_task_definitions.sql', required: true },
  { file: '0059_smart_task_run_claims.sql', required: true },
  { file: '0060_smart_task_calendar_cursors.sql', required: true },
  { file: '0061_smart_task_effect_receipts.sql', required: true },
  { file: '0062_workforce_staff_directory.sql', required: true },
  { file: '0063_staff_hours_generation.sql', required: true },
  { file: '0067_team_approval_authority.sql', required: true },
  { file: '0064_job_cost_assessments.sql', required: true },
  { file: '0065_multiline_quotes.sql', required: true },
  { file: '0066_intake_lead_progression.sql', required: true },
  { file: '0068_workforce_competency.sql', required: true },
  { file: '0069_customer_outreach_holds.sql', required: true },
  { file: '0070_smart_task_record_effects.sql', required: true },
  { file: '0071_restrict_business_credentials.sql', required: true },
  { file: '0072_booking_quote_reissue.sql', required: true },
  { file: '0073_tzfd_paid_site_grants.sql', required: true },
  { file: '0074_auth_login_restricted_role.sql', required: true },
  // Issue #613: quote follow-up review effect in the daily receipt subsystem.
  { file: '0075_smart_task_quote_review.sql', required: true },
  { file: '0076_workforce_model_budget_pool.sql', required: true },
  { file: '0077_company_ai_monthly_budget.sql', required: true },
  { file: '0078_service_payment_methods.sql', required: true },
  { file: '0079_service_invoice_payment_evidence.sql', required: true },
  // Owner-requested activation of post-MVP features (#1164, #1163, #1153, #1154). Routes stay default off.
  { file: '0080_staff_attendance.sql', required: true },
  { file: '0081_site_history.sql', required: true },
  { file: '0082_business_assets_fleet.sql', required: true },
  // Issue #489/#1218: durable per-source claims for Agent Team duty drafts.
  { file: '0084_workforce_duty_item_claims.sql', required: true },
  // Issue #489/#1218: durable send record for approved Agent Team customer emails.
  { file: '0085_workforce_customer_email_outbox.sql', required: true },
  // Issue #630: versioned booking calendar settings.
  { file: '0086_booking_calendar_settings.sql', required: true },
  // Issue #931/#489: earned-autonomy evidence, with the Agent Team customer email writer.
  { file: '0087_autonomy_output_evidence.sql', required: true },
  // Issues #706/#630: recurring booking series.
  { file: '0088_booking_series.sql', required: true },
  { file: '0089_tzfd_booking_site_grants.sql', required: true },
  { file: '0090_workforce_team_morning_brief.sql', required: true },
  { file: '0091_tzfd_plugin_checkout_intents.sql', required: true },
  // Issue #1115/#684: revocable customer view links for issued service invoices.
  { file: '0092_service_invoice_share_links.sql', required: true },
  // Issue #631: private versioned native Academy publication snapshots.
  { file: '0094_academy_published_curriculum.sql', required: true },
  // Issue #931/#489: owner-reviewed Agent Team autonomy grants and their use at dispatch.
  { file: '0096_autonomy_team_grants.sql', required: true },
  // Issue #1115/#684: append-only reversal of a receipt recorded in error.
  { file: '0097_service_invoice_payment_reversals.sql', required: true },
  // Approval tenant authority follows the registered receipt-reversal migration.
  { file: '0098_approvals_tenant_authority.sql', required: true },
  // Issue #1407: durable internal API customer/property creation idempotency receipts.
  { file: '0099_api_v1_customer_idempotency_receipts.sql', required: true },
  // Issue #1407/#1424: durable API visit creation replay receipts.
  { file: '0100_api_v1_visit_creation_receipts.sql', required: true },
  // Issue #788: the public text chat widget's tables and the chat reply claims it needs.
  { file: '0101_chatbot_widget_reply_tables.sql', required: true },
];

const migrationPath = (file) => resolve(rootDir, 'migrations', file);

// Check every entry before touching the database. A missing required file is fatal.
const missingRequired = MIGRATIONS.filter((m) => m.required && !existsSync(migrationPath(m.file)));
const missingOptional = MIGRATIONS.filter((m) => !m.required && !existsSync(migrationPath(m.file)));

if (missingOptional.length > 0) {
  const names = missingOptional.map((m) => m.file).join(', ');
  console.warn('');
  console.warn('!!! WARNING: OPTIONAL MIGRATION FILES ARE MISSING FROM THIS REPOSITORY !!!');
  console.warn(`!!! ${names}`);
  console.warn('!!! The schema they create is NOT applied by this run. It must be supplied by the owner.');
  console.warn('');
}

if (missingRequired.length > 0) {
  console.error('❌ Required migration files are missing. Nothing was applied.');
  for (const m of missingRequired) {
    console.error(`   - ${m.file}`);
  }
  process.exit(1);
}

if (dryRun) {
  console.log(`Dry run. ${MIGRATIONS.length} entries in apply order. Nothing was applied.`);
  MIGRATIONS.forEach((m, i) => {
    console.log(`${String(i + 1).padStart(2, ' ')}. ${m.file}${m.required ? '' : ' (optional)'}`);
  });
  process.exit(0);
}

/**
 * Count top-level SQL statements in a migration file. Naïve `split(';')`
 * would over-count because dollar-quoted PL/pgSQL bodies (used in 0004
 * for FK guards: `DO $$ BEGIN ... END $$;`) contain their own semicolons.
 * This walker tracks the open dollar tag (e.g. `$$` or `$tag$`) so only
 * top-level `;` characters are counted. Returns the number of executable
 * statements terminated by `;` (line comments and blank lines ignored).
 */
function countStatements(sql) {
  const stripped = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  let i = 0;
  let count = 0;
  let openTag = null; // current dollar tag, e.g. "$$" or "$plpgsql$"
  while (i < stripped.length) {
    const ch = stripped[i];
    if (openTag) {
      if (stripped.startsWith(openTag, i)) {
        i += openTag.length;
        openTag = null;
        continue;
      }
      i++;
      continue;
    }
    if (ch === '$') {
      const m = /^\$[A-Za-z0-9_]*\$/.exec(stripped.slice(i));
      if (m) {
        openTag = m[0];
        i += m[0].length;
        continue;
      }
    }
    if (ch === "'") {
      // skip single-quoted string (handles '' escape)
      i++;
      while (i < stripped.length) {
        if (stripped[i] === "'") {
          if (stripped[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === ';') {
      count++;
    }
    i++;
  }
  return count;
}

async function runMigrations() {
  const { default: pg } = await import('pg');
  const { Pool } = pg;
  const pool = new Pool({ connectionString: dbUrl });

  console.log('🔄 Running safe database migration...\n');

  try {
    const client = await pool.connect();
    try {
      for (const entry of MIGRATIONS) {
        const migrationFile = migrationPath(entry.file);
        if (!existsSync(migrationFile)) {
          // Only optional entries reach here (required ones were checked above).
          console.warn(`!!! OPTIONAL migration not present, skipping: ${entry.file}`);
          continue;
        }

        const journalSql = readFileSync(migrationFile, 'utf8');
        const fileName = migrationFile.split('/').pop();
        const sql = entry.file === '0079_service_invoice_payment_evidence.sql'
          ? replayableReceiptEvidence0079(journalSql)
          : entry.file === '0076_workforce_model_budget_pool.sql'
            ? ownerSafeBudgetPool0076(journalSql)
            : journalSql;
        const statementCount = countStatements(sql);

        console.log(`📄 Applying: ${fileName} (${statementCount} statements)`);

        // Execute the entire migration file as a single multi-statement
        // simple Query (pg sends it through to PostgreSQL's parser as-is).
        // Doing this — rather than naively splitting on `;` — preserves
        // dollar-quoted PL/pgSQL bodies like `DO $$ BEGIN ... END $$;`
        // used in 0004 for idempotent FK guards. We also wrap each file
        // in BEGIN/COMMIT so a failure halfway through can never leave the
        // schema in a half-applied state.
        const t0 = Date.now();
        try {
          await client.query('BEGIN');
          await client.query(sql);
          await client.query('COMMIT');
          const durationMs = Date.now() - t0;
          // Structured machine-readable line so the system-update service
          // can parse per-file results and surface them in the admin UI
          // (task #196). Format is intentionally a single JSON object on
          // one line, sandwiched in `__MIGRATION_RESULT__:` markers.
          console.log(`__MIGRATION_RESULT__:${JSON.stringify({
            file: fileName,
            statements: statementCount,
            durationMs,
            status: 'applied',
          })}`);
          console.log(`   ✅ ${fileName} applied (${statementCount} statements, ${durationMs}ms)`);
        } catch (err) {
          const durationMs = Date.now() - t0;
          console.log(`__MIGRATION_RESULT__:${JSON.stringify({
            file: fileName,
            statements: statementCount,
            durationMs,
            status: 'failed',
            error: err.message,
          })}`);
          try { await client.query('ROLLBACK'); } catch { /* ignore */ }
          console.error(`   ❌ Failed: ${fileName}`);
          console.error(`      ${err.message}`);
          throw err;
        }
        console.log('');
      }

      console.log('✅ Migration complete. Your database is up to date.');
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('\n❌ Migration failed:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

runMigrations();
