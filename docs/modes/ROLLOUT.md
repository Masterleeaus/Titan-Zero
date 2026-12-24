# Historical rollout reference — not a current product or deployment mode

Titan Zero is one native cleaning-business application. [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [native deployment](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/DEPLOY_PROCEDURE.md), and [release #473](https://github.com/Masterleeaus/Titan-Zero/issues/473) govern. Feature flags and legacy mode contracts are implementation details only; no separate customer app, host or identity. The integrated public landing/pricing routes in Titan-Zero are the launch target (titanzero.io public marketing, titanzero.pro authenticated app); the separate Titan Zero Website repository supplies content and imagery only. Verify actual hostname routing and public/private boundaries on staging.

Retained implementation, security and test evidence: [original note](https://github.com/Masterleeaus/Titan-Zero/blob/e9edefe0bfab89bc661058f30da8b70449772ac6/docs/modes/ROLLOUT.md). Verify actual current route/flag/tenant contracts before any activation. This note grants no deployment authority.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Rollout / rollback for mode navigation

1. Verify the trusted communications host maps to `comms` in `/api/desk-mode`; reject unexpected hosts.
2. Keep `VITE_ENABLE_CHATBOT_INBOX` disabled until the server's chatbot agent routes, database, session company-scope checks and staff permissions are independently verified.
3. Once verified, deploy server routes and matching client flag together; test both deep links and reload on the communications host.
4. Test an unrelated workforce host: it must show a mode-unavailable explanation and fail server route guards. Test an unauthenticated request and two distinct companies.
5. Confirm marketer and staff actions are limited by roles at the API, not merely by sidebar visibility.
6. Roll back by disabling `VITE_ENABLE_CHATBOT_INBOX` and redeploying the client; leave existing server guards in place.

The implementation does not enable unverified providers, change central identity, or change tenant keys.

7. Test unknown hosts and repeated Host values: /api/desk-mode must return 404, regardless of X-Forwarded-Host.
8. Require `source: "host"` in the client before treating a mode as available.
