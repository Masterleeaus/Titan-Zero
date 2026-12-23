# Mounted two-step browser recovery fixture

This test-only bundle mounts the actual LoginPage and TwoStepSignIn React components
with their real providers, auth transport and browser storage. All HTTP requests
are confined to a synthetic loopback server; no real credential or provider is used.
The small bundle is independent of the full production build.

From the repository root, with dependencies installed:

```sh
node_modules/.bin/esbuild tests/fixtures/two-step-recovery-browser/entry.tsx \
  --bundle --format=iife --platform=browser --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --loader:.png=dataurl --loader:.svg=dataurl \
  --outfile=/tmp/pair-two-step-browser.js
node tests/fixtures/two-step-recovery-browser/verify.cjs
```

Use `NODE_PATH` if Playwright is available in a separate local installation;
`AUTH_BROWSER_EXECUTABLE` optionally selects a local Chromium executable.
`TWO_STEP_BROWSER_BUNDLE` can override the bundle path.

The seven scenarios include known vs arbitrary 403 bodies, unavailable tab storage,
verified session storage recovery without reusing the single-use MFA challenge,
a real 15-second held-request deadline, safe setup URI and ten backup-code shape
validation, and expired challenge restart.
