#!/bin/bash
set -e

DEPLOY_ENV="${DEPLOY_ENV:-production}"
case "$DEPLOY_ENV" in
  production) APP_DIR=/home/admin/apps/desk; APP_PORT_VALUE=5000 ;;
  staging)
    APP_DIR="$(cd -P -- "$(dirname "$0")" && pwd -P)"
    source "$APP_DIR/scripts/staging-deployment-env.sh"
    require_staging_config "$APP_DIR"
    APP_PORT_VALUE="$STAGING_PORT"
    ;;
  *) echo "Stopped: DEPLOY_ENV must be 'production' or 'staging'." >&2; exit 1 ;;
esac
cd "$APP_DIR"

# Production target is Node 22.13+ and port 5000, matching the Dockerfile.
# NODE_BIN may point at a supported Node 22 binary; otherwise the first `node` on PATH is used.
NODE_BIN="${NODE_BIN:-node}"
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node')"
if ! [[ "$NODE_VERSION" =~ ^22[.]([1-9][0-9]*|0)[.]([1-9][0-9]*|0)$ ]] || (( BASH_REMATCH[1] < 13 )); then
    echo "start-production.sh: Node 22.13+ is required, found $NODE_VERSION" >&2
    exit 1
fi

export NODE_ENV=production
export PORT="$APP_PORT_VALUE"
export APP_PORT="$APP_PORT_VALUE"

exec "$NODE_BIN" \
    "$APP_DIR/dist/index.js"
