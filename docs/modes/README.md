# Historical rollout reference — not a current product or deployment mode

Titan Zero is one native cleaning-business application. [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [native deployment](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/DEPLOY_PROCEDURE.md), and [release #473](https://github.com/Masterleeaus/Titan-Zero/issues/473) govern. Feature flags and legacy mode contracts are implementation details only; no separate customer app, host or identity. The integrated public landing/pricing routes in Titan-Zero are the launch target (titanzero.io public marketing, titanzero.pro authenticated app); the separate Titan Zero Website repository supplies content and imagery only. Verify actual hostname routing and public/private boundaries on staging.

Retained implementation, security and test evidence: [original note](https://github.com/Masterleeaus/Titan-Zero/blob/e9edefe0bfab89bc661058f30da8b70449772ac6/docs/modes/README.md). Verify actual current route/flag/tenant contracts before any activation. This note grants no deployment authority.

## Archived implementation and security note (not current deployment direction)

# Marketing and Omnichannel Inbox — source boundaries

Issue #52 implementation pass: the authenticated server `GET /api/desk-mode` remains the sole mode discovery source. The server's `comms` mode contains two user-visible destinations: **Marketing** and **Omnichannel Inbox**. These are not independently authorized tenant identities.

- UI entry points: `/app/modes/marketing` and `/app/modes/inbox`.
- Inbox UI: `/app/chatbot-inbox`, behind `VITE_ENABLE_CHATBOT_INBOX=true` and authenticated mode lookup.
- The mode selector is URL-based so reloading a destination retains the selection. It never persists a company ID.
- Company identity and roles must be resolved by server auth/session middleware for all data operations; UI-only guards are not sufficient.
- The feature gate and mode guard return informative unavailable screens instead of accidentally advertising a working inbox.
- The existing server host-based module guards remain authoritative for guarded APIs.

**Not complete:** company-specific capability provisioning, authorized company switching, comprehensive server enforcement of every marketing/inbox API and a live channel integration test. This work does not close #52.

## Host-bound availability

The client treats `source: "default"` as unverified. The server `/api/desk-mode` endpoint rejects unknown and repeated Host values with HTTP 404 before returning mode discovery. X-Forwarded-Host and browser-supplied company parameters are never sources of server authorization.
