import { isIP } from 'node:net';

const PROFILE = 'reviewed-split-v1';
const rolePattern = /^[a-z_][a-z0-9_]{0,62}$/;
const dbPattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/;
const sslPattern = /^sslmode=(?:disable|allow|prefer|require|verify-ca|verify-full)$/;
const containsControl = value => [...value].some(character => {
 const code=character.codePointAt(0);
 return code<32||code===127;
});
const deny = code => Object.freeze({ status: 'denied', code });
const own = (o,k) => Object.hasOwn(o,k) ? o[k] : undefined;

// A deliberately narrow syntactic classifier, not authorization or a DB check.
// Never return credentials, connection strings, identities or exception text.
function parse(value) {
 if (typeof value !== 'string' || value.length < 1 || value.length > 4096 || /[\s\\#]/u.test(value)||containsControl(value)) return null;
 try {
  const match = /^postgres(?:ql)?:\/\/([^/?#]+)\/([^/?#]+)(?:\?([^#]*))?$/.exec(value);
  if (!match || match[1].split('@').length !== 2) return null;
  const rawDb = decodeURIComponent(match[2]);
  if (!dbPattern.test(rawDb)) return null;
  const q = match[3]; let ssl = '';
  if (q !== undefined) {
   if (!sslPattern.test(q)) return null;
   ssl = q.slice(8);
  }
  const u = new URL(value);
  if (!/^postgres(?:ql)?:$/.test(u.protocol) || !u.hostname || u.hash) return null;
  const role = decodeURIComponent(u.username), db = decodeURIComponent(u.pathname.slice(1));
  if (containsControl(decodeURIComponent(u.password))) return null; // Reject decoded controls without retaining the password.
  if (!rolePattern.test(role) || db !== rawDb || !u.pathname.startsWith('/')) return null;
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[')) {
   if (!host.endsWith(']') || isIP(host.slice(1,-1)) !== 6) return null;
  } else if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes('..') || (/^[0-9.]+$/.test(host) && isIP(host) !== 4)) return null;
  const port = u.port || '5432';
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return null;
  return { role, host, port, db, ssl };
 } catch { return null; }
}
const sameEndpoint = (a,b) => a.host === b.host && a.port === b.port && a.db === b.db;

export function classifyReviewedMigrationRole(input) {
 try {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) return deny('invalid_input');
  if (own(input,'profile') !== PROFILE) return deny('reviewed_split_profile_required');
  const target = own(input,'target');
  if (target !== 'production' && target !== 'staging') return deny('invalid_target');
  const overrides = own(input,'overrideKeys'), dotenv = own(input,'dotenvKeys');
  if (!Array.isArray(overrides) || !Array.isArray(dotenv) || [...overrides,...dotenv].some(k=>typeof k !== 'string')) return deny('unverified_environment_keys');
  if (overrides.some(k=>/^PG/i.test(k.trim())) || dotenv.some(k=>/^PG/i.test(k.trim()))) return deny('postgres_override_present');
  if (dotenv.some(k=>['MIGRATION_DATABASE_URL','STAGING_MIGRATION_DATABASE_URL'].includes(k.trim()))) return deny('migration_secret_in_app_dotenv');
  const prod = own(input,'productionMigrationUrl'), stage = own(input,'stagingMigrationUrl');
  if ((target === 'production' && stage !== undefined) || (target === 'staging' && prod !== undefined)) return deny('cross_environment_migration_credential');
  const selected = target === 'production' ? prod : stage;
  if (typeof selected !== 'string' || !selected) return deny('migration_credential_required');
  const runtime = parse(own(input,'runtimeUrl')), migration = parse(selected);
  if (!runtime || !migration) return deny('invalid_database_reference');
  if (!sameEndpoint(runtime,migration)) return deny('database_target_mismatch');
  if (runtime.ssl !== migration.ssl) return deny('tls_policy_mismatch');
  if (runtime.role === migration.role) return deny('distinct_database_roles_required');
  if (target === 'staging') {
   const production = parse(own(input,'productionRuntimeUrl'));
   if (!production) return deny('production_reference_required');
   if (sameEndpoint(runtime,production) || runtime.db === production.db) return deny('staging_database_not_isolated');
  }
  return Object.freeze({ status:'candidate', profile:PROFILE, target, requiresLiveRoleVerification:true });
 } catch { return deny('invalid_input'); }
}
