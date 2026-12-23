# Auth recovery browser regression

This manual fixture serves the production client bundle on loopback, with synthetic users and mocked HTTP responses only. It makes no requests to a live service, does not require credentials, and checks successful admin/user login, invalid credentials, held refresh, failed network refresh, held session validation, and a capability service outage. The authenticated shell mode-icon hotfix must also be present in the built bundle.

From repository root, build with `npx vite build`; then run the fixture using a local Playwright installation and Chromium. If Playwright is not installed in the project, point `NODE_PATH` to an existing local installation. Optionally specify a Chromium executable with `AUTH_BROWSER_EXECUTABLE`.

```sh
node tests/fixtures/auth-recovery-browser/verify.cjs
```
