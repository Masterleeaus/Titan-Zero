#!/bin/bash
# Deploys the code that is already in this folder (issue #702). It does not fetch code: put the reviewed
# revision here first (see docs/DEPLOY_PACK.md, "Current deploy path"). Order:
#   1. check Node 22 and the lockfile, install exactly the locked packages (npm ci);
#   2. build the app and the plugin backend, so a failed build changes nothing on the database;
#   3. back up the database (pg_dump), then apply the migrations (npm run db:migrate);
#   4. restart the app only after every migration succeeded.
# Any failed step stops the deploy, and the running app keeps running on the old code.
#
# Same-host staging (#473) requires explicit DEPLOY_ENV=staging and isolated STAGING_* values.
# Name-only staging is refused; unset DEPLOY_ENV keeps the production default.
set -euo pipefail

# An explicit URI is not the only source of native libpq connection behavior.
# PGHOSTADDR can redirect pg_dump even when the URI host used by Node pg is
# explicit; service and startup defaults can make backup and migration differ.
# Refuse before any external command, without printing configuration values.
pg_override_keys=(PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGSYSCONFDIR PGOPTIONS PGSSLMODE PGREQUIRESSL)
for pg_override in "${pg_override_keys[@]}"; do
  if [[ -v "$pg_override" ]]; then
    printf '%s\n' 'Stopped: Unset inherited PostgreSQL target, service and session overrides before deployment.' >&2
    exit 1
  fi
done

# Keep the dedicated backup credentials shell-local before any external process
# (including npm lifecycle scripts and PM2). Clear inherited export attributes.
unset deploy_backup_prod deploy_backup_stage BACKUP_TARGET
declare +x deploy_backup_prod="${BACKUP_DATABASE_URL:-}"
declare +x deploy_backup_stage="${STAGING_BACKUP_DATABASE_URL:-}"
export -n deploy_backup_prod deploy_backup_stage
unset BACKUP_DATABASE_URL STAGING_BACKUP_DATABASE_URL

# The migration child also loads checkout .env when a variable is absent from
# the inherited environment. Inspect only keys before the first '=' with the
# same whitespace trimming as its JS parser; never print/copy/source values.
# Resolve the same directory as dirname "$0", without launching it yet.
if [[ "$0" == */* ]]; then pg_dotenv="${0%/*}/.env"; else pg_dotenv=.env; fi
if [[ -f "$pg_dotenv" ]]; then
  if [[ ! -r "$pg_dotenv" ]]; then
    printf '%s\n' 'Stopped: Cannot inspect deployment dotenv keys safely.' >&2
    exit 1
  fi
  # UTF-8 bytes avoid locale-dependent Bash \u expansion on minimal hosts.
  pg_trim=$' \t\r\n\v\f\xc2\xa0\xe1\x9a\x80\xe2\x80\x80\xe2\x80\x81\xe2\x80\x82\xe2\x80\x83\xe2\x80\x84\xe2\x80\x85\xe2\x80\x86\xe2\x80\x87\xe2\x80\x88\xe2\x80\x89\xe2\x80\x8a\xe2\x80\xa8\xe2\x80\xa9\xe2\x80\xaf\xe2\x81\x9f\xe3\x80\x80\xef\xbb\xbf'
  while IFS= read -r pg_line || [[ -n "$pg_line" ]]; do
    [[ "$pg_line" == *=* ]] || continue
    pg_key="${pg_line%%=*}"
    unset pg_line
    while [[ "$pg_key" == ["$pg_trim"]* ]]; do pg_key="${pg_key:1}"; done
    while [[ "$pg_key" == *["$pg_trim"] ]]; do pg_key="${pg_key:0:${#pg_key}-1}"; done
    case "$pg_key" in
      BACKUP_DATABASE_URL|STAGING_BACKUP_DATABASE_URL)
        printf '%s\n' 'Stopped: Remove deployment-only backup credentials from the deployment dotenv file before deployment.' >&2
        exit 1 ;;
    esac
    for pg_override in "${pg_override_keys[@]}"; do
      if [[ "$pg_key" == "$pg_override" ]]; then
        printf '%s\n' 'Stopped: Remove PostgreSQL target, service and session overrides from the deployment dotenv file before deployment.' >&2
        exit 1
      fi
    done
  done < "$pg_dotenv"
fi
unset pg_override pg_override_keys pg_dotenv pg_trim pg_line pg_key

cd "$(dirname "$0")"

# Reads one setting from .env the same way the migration runner does. Prints nothing when absent.
read_env_file() {
  [ -f .env ] || return 0
  ENV_KEY="$1" node -e '
    const fs = require("fs");
    for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i !== -1 && t.slice(0, i).trim() === process.env.ENV_KEY) {
        process.stdout.write(t.slice(i + 1).trim().replace(/^["\x27]|["\x27]$/g, ""));
        break;
      }
    }'
}

PRODUCTION_APP_NAME="agentlabs"
PRODUCTION_PORT="5000"
DEPLOY_ENV="${DEPLOY_ENV:-production}"
case "$DEPLOY_ENV" in
  production)
    APP_NAME="${DEPLOY_PM2_NAME:-$PRODUCTION_APP_NAME}"
    if ! [[ "$APP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]]; then
      echo "Stopped: DEPLOY_PM2_NAME may only use letters, digits, dot, dash and underscore." >&2
      exit 1
    fi
    if [ "$APP_NAME" != "$PRODUCTION_APP_NAME" ]; then
      echo "Stopped: named staging requires explicit DEPLOY_ENV=staging." >&2
      exit 1
    fi
    APP_PORT="${PORT:-$(read_env_file PORT)}"
    ;;
  staging)
    APP_NAME="${STAGING_PM2_NAME:-}"
    if ! [[ "$APP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] || [ "$APP_NAME" = agentlabs ]; then
      echo "Stopped: STAGING_PM2_NAME must be a separate valid name, not agentlabs." >&2
      exit 1
    fi
    if [ -n "${DEPLOY_PM2_NAME:-}" ] && [ "$DEPLOY_PM2_NAME" != "$APP_NAME" ]; then
      echo "Stopped: conflicting PM2 names." >&2
      exit 1
    fi
    source ./scripts/staging-deployment-env.sh
    require_staging_config "$(pwd -P)"
    APP_PORT="$STAGING_PORT"
    ;;
  *) echo "Stopped: DEPLOY_ENV must be 'production' or 'staging'." >&2; exit 1 ;;
esac

echo "Deploying the code already in $(pwd) as PM2 app \"$APP_NAME\". This script does not pull code."

echo "Checking Node version (Node 22.13+ required)..."
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major !== 22 || minor < 13) { console.error("Node 22.13+ is required, found " + process.versions.node); process.exit(1); }'

# Pin the same physical checkout and executable identity for both deployment modes.
PM2_CWD="$(pwd -P)"
PM2_NPM="$(command -v npm || true)"
PM2_NODE="$(node -p 'require("node:fs").realpathSync(process.execPath)')"
if [[ "$PM2_NPM" != /* || "$PM2_NODE" != /* ]]; then
  echo "Stopped: cannot resolve npm and Node executable paths for deployment." >&2
  exit 1
fi

# Inspect PM2 locally without logging environment variables. The app name alone
# does not establish that the registered process belongs to this checkout/runtime.
pm2_presence() {
  pm2 jlist | APP_NAME="$APP_NAME" EXPECTED_CWD="$PM2_CWD" EXPECTED_NPM="$PM2_NPM" node -e '
    try {
      const fs = require("fs"), path = require("path");
      const rows = JSON.parse(fs.readFileSync(0, "utf8"));
      if (!Array.isArray(rows) || rows.some(row => !row || typeof row.name !== "string")) process.exit(1);
      const matches = rows.filter(row => row.name === process.env.APP_NAME);
      if (matches.length > 1) process.exit(1);
      if (matches.length === 1) {
        const config = matches[0].pm2_env;
        const cwd = config?.pm_cwd, executable = config?.pm_exec_path;
        const expected = process.env.EXPECTED_CWD;
        if (typeof cwd !== "string" || !path.isAbsolute(cwd) ||
            fs.realpathSync(cwd) !== expected ||
            typeof executable !== "string" || !path.isAbsolute(executable)) process.exit(1);
        // PM2 fork mode launches this effective interpreter with node_args before script args.
        const interpreter = config.exec_interpreter;
        const interpreterArgs = config.node_args;
        const aliasArgs = config.interpreter_args;
        const emptyArgs = args => args === "" || (Array.isArray(args) && args.length === 0);
        if (config.exec_mode !== "fork_mode" ||
            typeof interpreter !== "string" || !path.isAbsolute(interpreter) ||
            fs.realpathSync(interpreter) !== fs.realpathSync(process.execPath) ||
            !emptyArgs(interpreterArgs) || (aliasArgs != null && !emptyArgs(aliasArgs))) process.exit(1);
        const entry = fs.realpathSync(executable), npm = process.env.EXPECTED_NPM;
        const args = config.args;
        const npmStart = args === "run start" ||
          (Array.isArray(args) && args.length === 2 && args[0] === "run" && args[1] === "start");
        const noArgs = args == null || args === "" || (Array.isArray(args) && args.length === 0);
        const direct = entry === path.join(expected, "dist/index.js");
        if (!(direct && noArgs) &&
            !(npmStart && npm && path.isAbsolute(npm) && entry === fs.realpathSync(npm))) process.exit(1);
      }
      process.stdout.write(matches.length === 1 ? "present" : "absent");
    } catch { process.exit(1); }'
}

if [ "$DEPLOY_ENV" = staging ]; then
  # Compare physical paths, including existing symlinks and not-yet-created directories.
  # Explicit production location is mandatory for a custom staging backup location.
  if [ -n "${DEPLOY_BACKUP_DIR:-}" ] && [ -z "${PRODUCTION_BACKUP_DIR:-}" ]; then
    echo "Stopped: custom staging backup needs PRODUCTION_BACKUP_DIR." >&2
    exit 1
  fi
  BACKUP_DIR="${DEPLOY_BACKUP_DIR:-$HOME/supercharged-backups-$APP_NAME}"
  if ! BACKUP_DIR="$(STAGE_BACKUP="$BACKUP_DIR" PROD_DEFAULT="$HOME/supercharged-backups" \
    PROD_CUSTOM="${PRODUCTION_BACKUP_DIR:-}" node -e '
      const fs=require("fs"), path=require("path");
      function physical(p) {
        if (!path.isAbsolute(p) || p.split(path.sep).includes("..")) throw Error();
        p=path.resolve(p);
        const suffix=[];
        for (;;) {
          let exists;
          try { fs.lstatSync(p); exists=true; } catch(e) { if(e.code!=="ENOENT")throw e; exists=false; }
          if(exists) return path.join(fs.realpathSync(p),...suffix);
          const parent=path.dirname(p);
          if(parent===p)throw Error();
          suffix.unshift(path.basename(p));p=parent;
        }
      }
      function contains(a,b) {const r=path.relative(a,b);return r===""||(!r.startsWith(".."+path.sep)&&r!==".."&&!path.isAbsolute(r));}
      try {
        const stage=physical(process.env.STAGE_BACKUP);
        for(const p of [process.env.PROD_DEFAULT,process.env.PROD_CUSTOM].filter(Boolean)){
          const prod=physical(p);
          if(contains(prod,stage)||contains(stage,prod))process.exit(1);
        }
        process.stdout.write(stage);
      }catch{process.exit(1);}')"; then
    echo "Stopped: staging backup directory overlaps production or is ambiguous." >&2
    exit 1
  fi
  unset PRODUCTION_BACKUP_DIR
  if ! pm2_presence >/dev/null; then
    echo "Stopped: cannot verify staging PM2 registration and checkout." >&2
    exit 1
  fi
else
  BACKUP_DIR="${DEPLOY_BACKUP_DIR:-$HOME/supercharged-backups}"
fi

echo "Checking the lockfile..."
if [ ! -f package-lock.json ]; then
  echo "Stopped: package-lock.json is missing, so the packages CI tested can't be installed." >&2
  exit 1
fi

echo "Installing the locked dependencies (npm ci)..."
# npm ci refuses when package.json and package-lock.json disagree, and never rewrites the lockfile.
if ! npm ci; then
  echo "Stopped: npm ci failed. If it says package.json and package-lock.json are out of sync, fix the lockfile in a pull request; don't run npm install on the server." >&2
  exit 1
fi

echo "Building the app..."
npm run build

echo "Building the plugin backend..."
node scripts/build-plugin-backend.js

# DATABASE_URL comes from the environment, or from .env the same way the migration runner reads it.
if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL="$(read_env_file DATABASE_URL)"
  export DATABASE_URL
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "Stopped: DATABASE_URL is not set (environment or .env). Nothing was migrated or restarted." >&2
  exit 1
fi

# Backup-only credentials may bypass RLS for complete archives, unlike the app.
# Never inherit a production backup URL in staging; require an explicit staging URL.
# Keep backup credentials in the deployment process only, not the app .env or PM2.
if [ "$DEPLOY_ENV" = staging ]; then
  BACKUP_TARGET="${deploy_backup_stage:-$DATABASE_URL}"
else
  BACKUP_TARGET="${deploy_backup_prod:-$DATABASE_URL}"
fi
unset deploy_backup_prod deploy_backup_stage
export -n BACKUP_TARGET
if ! BACKUP_TARGET_TO_CHECK="$BACKUP_TARGET" DATABASE_URL_TO_CHECK="$DATABASE_URL" node -e '
  function endpoint(value) {
    const u = new URL(value);
    const db = decodeURIComponent(u.pathname.slice(1));
    if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname || !db || db.includes("/") ||
        u.hash || [...u.searchParams.keys()].some(k => k !== "sslmode") ||
        u.searchParams.getAll("sslmode").length > 1) throw Error();
    return JSON.stringify([u.hostname.toLowerCase(), u.port || "5432", db]);
  }
  try {
    if (endpoint(process.env.BACKUP_TARGET_TO_CHECK) !== endpoint(process.env.DATABASE_URL_TO_CHECK)) process.exit(1);
  } catch { process.exit(1); }
'; then
  echo "Stopped: backup and migration must identify the same unambiguous PostgreSQL host, port and database." >&2
  exit 1
fi

if ! initial_presence="$(pm2_presence)"; then
  echo "Stopped: cannot verify a unique PM2 application registration. Check PM2 before migrating." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1 || ! command -v pg_restore >/dev/null 2>&1; then
  echo "Stopped: pg_dump and pg_restore are needed for the backup before migrations. Install the PostgreSQL client tools." >&2
  exit 1
fi
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
BACKUP_TMP="$(umask 077; mktemp "$BACKUP_DIR/pre-deploy-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX.partial")"
BACKUP_FILE="${BACKUP_TMP%.partial}.dump"
# An interrupted or failed backup must never appear as a completed recovery point.
trap 'rm -f -- "$BACKUP_TMP"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo "Backing up the database..."
# pg_dump's default row_security=off rejects an incomplete RLS-restricted archive.
# Supply the URI's password through PGPASSWORD, not the pg_dump command line.
( umask 077; BACKUP_TARGET_URI="$BACKUP_TARGET" BACKUP_ARCHIVE_PATH="$BACKUP_TMP" node -e '
  const { spawnSync } = require("node:child_process");
  const url = new URL(process.env.BACKUP_TARGET_URI);
  const env = { ...process.env };
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  url.password = "";
  delete env.BACKUP_TARGET_URI;
  const result = spawnSync("pg_dump", ["--format=custom", "--no-owner", "--file=" + env.BACKUP_ARCHIVE_PATH, "--dbname=" + url.href], { env, stdio: "inherit" });
  if (result.error || result.status !== 0) process.exit(1);
' )
unset BACKUP_TARGET
pg_restore --list "$BACKUP_TMP" >/dev/null
# Listing only reads the catalogue. Decode the archive data as well, without connecting to a DB.
pg_restore --file=/dev/null "$BACKUP_TMP"
# Same-directory hard link publishes atomically and refuses to overwrite a prior backup.
ln -- "$BACKUP_TMP" "$BACKUP_FILE"
rm -- "$BACKUP_TMP"
trap - EXIT INT TERM
echo "Backup archive decoded successfully: $BACKUP_FILE (restore rehearsal still required)."

echo "Applying database migrations (npm run db:migrate)..."
if ! npm run db:migrate; then
  echo "Stopped: a migration failed. The app was not restarted; verify the database and old app before retrying." >&2
  echo "Earlier migrations may have committed. Investigate and follow the approved recovery procedure. The pre-migration backup is $BACKUP_FILE" >&2
  exit 1
fi

echo "Restarting PM2 app \"$APP_NAME\" (app listens on port ${APP_PORT:-$PRODUCTION_PORT})..."
if ! presence="$(pm2_presence)"; then
  echo "Stopped: cannot verify PM2 registration after migration. Do not start a second process; inspect PM2 and the backup." >&2
  exit 1
fi
if [ "$presence" != "$initial_presence" ]; then
  echo "Stopped: PM2 registration appeared or disappeared after migration. Do not restart or start a replacement; inspect PM2 and the backup." >&2
  exit 1
fi
if [ "$presence" = "present" ]; then
  restart_args=()
  if [ "$DEPLOY_ENV" = staging ]; then restart_args=(--update-env); fi
  if ! pm2 restart "$APP_NAME" "${restart_args[@]}"; then
    echo "Stopped: PM2 restart failed. No fallback start attempted; inspect PM2 and the backup." >&2
    exit 1
  fi
else
  # Pin the same fork configuration that every subsequent inspection verifies.
  if ! pm2 start "$PM2_NPM" --name "$APP_NAME" --cwd "$PM2_CWD" \
    --execute-command --interpreter "$PM2_NODE" --node-args "" -- run start; then
    echo "Stopped: PM2 initial start failed. Inspect PM2 and the backup." >&2
    exit 1
  fi
fi

echo "Deployment finished. Pre-migration backup: $BACKUP_FILE"
