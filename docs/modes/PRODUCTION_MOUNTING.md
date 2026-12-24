# Historical rollout reference — not a current product or deployment mode

Titan Zero is one native cleaning-business application. [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [native deployment](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/DEPLOY_PROCEDURE.md), and [release #473](https://github.com/Masterleeaus/Titan-Zero/issues/473) govern. Feature flags and legacy mode contracts are implementation details only; no separate customer app, host or identity. The integrated public landing/pricing routes in Titan-Zero are the launch target (titanzero.io public marketing, titanzero.pro authenticated app); the separate Titan Zero Website repository supplies content and imagery only. Verify actual hostname routing and public/private boundaries on staging.

Retained implementation, security and test evidence: [original note](https://github.com/Masterleeaus/Titan-Zero/blob/e9edefe0bfab89bc661058f30da8b70449772ac6/docs/modes/PRODUCTION_MOUNTING.md). Verify actual current route/flag/tenant contracts before any activation. This note grants no deployment authority.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

# Inbox and Marketing: production integration contract

The first-class Inbox and Marketing Express adapters reuse existing business services and **never** instantiate in-memory stores in production. Their common adapter reads verified company and actor data exclusively from `res.locals`, after authentication and company-scope middleware.

The mounting point `registerOptionalCommsRoutes` is in `server/routes/core/optional-comms-routes.ts`. It is disabled by default. Set `COMMS_INBOX_ENABLED=true` or `COMMS_MARKETING_ENABLED=true` **only after** injecting real persistent services and promoting the corresponding database migrations. Startup throws when a flag is enabled without the dependency; mixed partial deployments fail before mounting either module.

Routes: `/api/comms/inbox` and `/api/comms/marketing`. Each request checks the configured Host, authenticated user, verified company, actor and role. Provider webhooks, persistent inbox storage and outbound deliveries remain out of scope; do not claim these modules are production ready.

## Service interface validation

Pass 7 adds a startup-time contract check for every route operation used by the first-class Inbox and Marketing routers. The check happens before any router mounts, including when both flags are enabled. This avoids deploying a partially implemented service interface. A green contract check does **not** prove that an implementation is persistent or that external delivery works.
