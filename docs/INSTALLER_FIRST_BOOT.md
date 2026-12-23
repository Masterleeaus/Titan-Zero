# Titan Zero first installation

This is the first-admin workflow only, not a release approval or an instruction to reinstall an existing system. Verify the approved artifact, migrations, runtime settings and database before opening the installer.

1. Set a long random `INSTALL_SETUP_TOKEN` in the **server-only** environment through the deployment secret mechanism; never set a `VITE_` variable, commit it, expose it in a URL, or print it in diagnostics. Also configure the required DATABASE_URL, SESSION_SECRET, JWT_SECRET and a separate CREDENTIAL_ENCRYPTION_KEY (canonical base64 of 32 random bytes). Store that encryption key securely and retain it across restarts; native admin sign-in requires mandatory authenticator setup. Start or restart the app with this environment.
2. Visit the trusted app origin over HTTPS at `/install` (HTTP is accepted by the browser wizard only on local loopback). Enter the privately configured setup token, company name, admin email and password. The token is sent only as the `X-Install-Token` request header. Do not configure reverse-proxy or application request logging to capture that header or request bodies.
3. A missing setup configuration is reported in system checks; a missing or wrong token refuses installation. A timeout or concurrent request has an uncertain outcome: check installation status before considering a retry. The wizard clears the entered token and password; enter them again only if the instance remains uninstalled.
4. Once `GET /api/installer/status` reports `{"installed":true}`, go to `/login`; do not re-run installation. Clear or rotate the setup token in the server environment and restart the service as appropriate. The installer also refuses further requests after installation.

While a nonblank setup token is configured and no account has committed, public signup and signup verification are disabled. Configure the same owner-first environment in every app worker before exposing a fresh installation. Hosted deployments without a setup token retain their normal signup policy.

Never send or paste real tokens/passwords into tickets, chat or shared terminal logs. The older compatibility installation guide is not a current deployment runbook.
