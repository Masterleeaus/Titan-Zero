#!/bin/bash
# Shared safety checks for both staging entrypoints. No database connection is made.
staging_fail() { echo "Stopped: $1" >&2; return 1; }

# Same-host deployment requires distinct database names, even under DNS aliases.
# Reject URL query overrides that could change connection identity.
staging_db_name() {
  DB_URL_TO_CHECK="$1" node -e '
    try {
      const u = new URL(process.env.DB_URL_TO_CHECK);
      const db = decodeURIComponent(u.pathname.slice(1));
      if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname ||
          !/^[A-Za-z0-9_.-]+$/.test(db) || u.hash) process.exit(1);
      if ([...u.searchParams.keys()].some(k => k !== "sslmode") ||
          u.searchParams.getAll("sslmode").length > 1) process.exit(1);
      process.stdout.write(db.toLowerCase());
    } catch { process.exit(1); }'
}
# Both an ancestor and a descendant share a checkout. Compare physical path
# components rather than string prefixes, including the root directory.
staging_paths_overlap() {
  local a="${1%/}" b="${2%/}"
  [[ "$a" == "$b" || "$a" == "$b/"* || "$b" == "$a/"* ]]
}
require_staging_config() {
  local expected="$1" physical prod_dir=/home/admin/apps/desk pm pa sm sa
  if [ -z "${STAGING_APP_DIR:-}" ] || [ -z "${STAGING_PORT:-}" ] ||
     [ -z "${STAGING_DATABASE_URL:-}" ] || [ -z "${PRODUCTION_DATABASE_URL:-}" ] ||
     [ "${STAGING_AUTH_DATABASE_URL+x}" != x ] || [ "${PRODUCTION_AUTH_DATABASE_URL+x}" != x ]; then
    staging_fail "staging needs STAGING_APP_DIR, STAGING_PORT, STAGING_DATABASE_URL, PRODUCTION_DATABASE_URL and explicit STAGING_AUTH_DATABASE_URL/PRODUCTION_AUTH_DATABASE_URL (empty means shared)." || return 1
  fi
  if ! [[ "$STAGING_PORT" =~ ^[1-9][0-9]{0,4}$ ]] ||
     [ "$STAGING_PORT" -gt 65535 ] || [ "$STAGING_PORT" = 5000 ]; then
    staging_fail "STAGING_PORT must be a canonical TCP port other than production port 5000." || return 1
  fi
  physical="$(cd -P -- "$STAGING_APP_DIR" 2>/dev/null && pwd -P)" || {
    staging_fail "STAGING_APP_DIR must exist." || return 1; }
  if [ -d "$prod_dir" ]; then prod_dir="$(cd -P -- "$prod_dir" && pwd -P)" || return 1; fi
  if staging_paths_overlap "$physical" "$prod_dir" || staging_paths_overlap "$physical" /home/admin/apps/desk ||
     [ "$physical" != "$expected" ]; then
    staging_fail "STAGING_APP_DIR must identify this separate physical checkout, not production." || return 1
  fi
  if ! pm="$(staging_db_name "$PRODUCTION_DATABASE_URL")" ||
     ! pa="$(staging_db_name "${PRODUCTION_AUTH_DATABASE_URL:-$PRODUCTION_DATABASE_URL}")" ||
     ! sm="$(staging_db_name "$STAGING_DATABASE_URL")" ||
     ! sa="$(staging_db_name "${STAGING_AUTH_DATABASE_URL:-$STAGING_DATABASE_URL}")"; then
    staging_fail "database references must be unambiguous PostgreSQL URLs." || return 1
  fi
  if [ "$sm" = "$pm" ] || [ "$sm" = "$pa" ] || [ "$sa" = "$pm" ] || [ "$sa" = "$pa" ]; then
    staging_fail "staging main or auth database name matches production." || return 1
  fi
  # Empty auth override is intentional: dotenv must not restore an inherited production URL.
  export DATABASE_URL="$STAGING_DATABASE_URL" AUTH_DATABASE_URL="$STAGING_AUTH_DATABASE_URL"
  export AUTH_SECRETS_ISOLATED="${STAGING_AUTH_SECRETS_ISOLATED:-false}"
  export PORT="$STAGING_PORT" APP_PORT="$STAGING_PORT"
  unset PRODUCTION_DATABASE_URL PRODUCTION_AUTH_DATABASE_URL
}
