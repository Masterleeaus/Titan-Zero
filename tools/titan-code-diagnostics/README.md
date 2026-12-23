# Titan Code read-only deployment connector (v3.3.32)

Optional loopback sidecar, imported from the owner-provided Titan Code v3.3.32 Deployment Evidence SERVER archive. Use alongside the canonical Titan Zero deploy.sh; do not replace its migration, backup, build, health or process lifecycle. No dependencies beyond Node 22+ and git for the recorder. No automatic activation, model calls, database access, application auth changes or deployment authority. Related: #702, #473, #364 (governed tools). Not a public customer API or a new MCP implementation.

## Install only after owner approval

Use a dedicated unprivileged account; commands below are for AlmaLinux/DirectAdmin and require root for provisioning. Inspect existing listeners and proxy configuration. Verify the effective absolute Node path in the unit and app loopback port (default 5000); ensure 43131 is unused. From this directory:

    id titan-diagnostics >/dev/null 2>&1 || useradd --system --no-create-home --shell /sbin/nologin titan-diagnostics
    install -d -m 0755 /opt/titan-code-diagnostics
    install -m 0644 server.mjs record-release.mjs /opt/titan-code-diagnostics/
    install -d -m 0750 -o root -g titan-diagnostics /etc/titan-code-diagnostics /var/lib/titan-code-diagnostics
    if [ ! -e /etc/titan-code-diagnostics/token ]; then
      (umask 027; openssl rand -hex 32 > /etc/titan-code-diagnostics/token)
    fi
    chown root:titan-diagnostics /etc/titan-code-diagnostics/token
    chmod 0640 /etc/titan-code-diagnostics/token
    install -m 0644 titan-code-diagnostics.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now titan-code-diagnostics
    systemctl status titan-code-diagnostics --no-pager

Merge the supplied exact-route proxy example into the existing HTTPS vhost using DirectAdmin-supported custom includes. Never overwrite generated vhosts. Apply proxy rate limits, disable shared caching and ensure Authorization headers are not logged. Require TLS, do not expose 43131 publicly, and do not enable wildcard CORS. Validate configuration before reload. Unauthenticated GET to /api/titan-code/deployment should return 401; HTML/404 indicates a missing route. Rotate the token by atomic file replacement and service restart, verify old token rejection. Never put tokens in GitHub, chat or AI prompts.

## Record a verified deployment

After the existing reviewed migration/build/deploy/health sequence succeeds, explicitly identify the actual checkout and immutable deployed artifact file:

    node /opt/titan-code-diagnostics/record-release.mjs /actual/checkout /actual/deployed-artifact-file /var/lib/titan-code-diagnostics/release.json
    chown root:titan-diagnostics /var/lib/titan-code-diagnostics/release.json
    chmod 0640 /var/lib/titan-code-diagnostics/release.json

If the actual artifact is unknown, leave the receipt absent. The recorder checks Git origin, tracked changes and normal index flags, HEAD, version and artifact digest, without inherited Git index/worktree overrides. This is operator evidence, not a hostile-host or runtime attestation. The operator receipt cannot prove the artifact was built from HEAD or that the running process uses it. Repeat after each verified deploy. No automated release or rollback action results from a mismatch. Receipt timestamps and live health observation are separate.

## Extension and API

Titan Code v3.3.32 or compatible extension: Projects > Titan Zero > deployment evidence. Enter the diagnostic token locally and optionally an independently obtained expected full Git SHA. Token is not persisted in that extension version. Copy sanitised evidence manually to authorised development agents. No autonomous agent access yet.

One authenticated GET /api/titan-code/deployment returns schema titan-zero-deployment-diagnostics/v1, repository, observedAt, health, release (null or commit/version/artifactSha256/recordedAt), releaseSource=operator-recorded and runtimeCommitVerified=false. Direct loopback-only /health/detailed observation with a dedicated HTTP agent (no ambient proxy, redirect, or unbounded response). Symlink and non-regular receipt files are refused. No arbitrary URLs, raw logs, customer records, database details or writes.

## Test / rollback

Run node --test tools/titan-code-diagnostics/connector.test.mjs from repo root. Original source package also has extension-level HTTP integration tests. Local tests do not verify live HTTPS, proxy configuration, app runtime identity, staging or actual Chrome.

To roll back, remove only the exact proxy route (validate and reload), disable/stop this service, revoke the token and remove its unit if desired. Retain operator evidence securely as appropriate. Do not change app deployment or data. Review and explicit owner approval before server installation. Existing staging restore and release certification obligations stay open.
