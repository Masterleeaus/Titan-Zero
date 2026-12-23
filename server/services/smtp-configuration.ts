/** Resolve one complete SMTP configuration. Never combine credentials from different sources. */
export type SmtpSource = 'database' | 'environment' | 'none';
export type SmtpInput = { host?: unknown; port?: unknown; user?: unknown; pass?: unknown; from?: unknown; fromName?: unknown };
export type SmtpConfig = { host: string; port: number; user: string; pass: string; from: string; fromName: string };
export type SmtpStatus = { configured: boolean; source: SmtpSource; host: string | null; port: number | null; user: string | null; hasPassword: boolean; missingFields: string[] };
function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  let result = value.trim();
  // Older settings sometimes stored extra JSON quoting. Do not use this for passwords.
  while (result.length > 2 && result.startsWith('"') && result.endsWith('"')) result = result.slice(1, -1).trim();
  return result;
}
function candidate(input: SmtpInput) {
  const host = text(input.host);
  const portText = typeof input.port === 'number' ? String(input.port) : text(input.port);
  const port = /^\d{1,5}$/.test(portText) && Number(portText) > 0 && Number(portText) <= 65535 ? Number(portText) : null;
  const user = text(input.user);
  const pass = typeof input.pass === 'string' && input.pass.trim() ? input.pass : '';
  const from = text(input.from) || user;
  const fromName = text(input.fromName);
  const missingFields = [!host && 'SMTP Host', !port && 'SMTP Port', !user && 'SMTP User', !pass && 'SMTP Password'].filter((item): item is string => typeof item === 'string');
  return { host, port, user, pass, from, fromName, missingFields };
}
export function smtpEnvironment(env: NodeJS.ProcessEnv): SmtpInput {
  return { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM || env.SMTP_FROM_EMAIL };
}
export function resolveSmtpConfiguration(database: SmtpInput, environment: SmtpInput): { config: SmtpConfig | null; status: SmtpStatus } {
  const db = candidate(database), env = candidate(environment);
  const source: SmtpSource = db.missingFields.length === 0 ? 'database' : env.missingFields.length === 0 ? 'environment' : 'none';
  const selected = source === 'database' ? db : source === 'environment' ? env : (db.host || db.user || db.pass || db.port ? db : env);
  const status: SmtpStatus = { configured: source !== 'none', source, host: selected.host || null, port: selected.port, user: selected.user || null, hasPassword: Boolean(selected.pass), missingFields: selected.missingFields };
  return { config: source === 'none' || selected.port === null ? null : { host: selected.host, port: selected.port, user: selected.user, pass: selected.pass, from: selected.from, fromName: selected.fromName }, status };
}
