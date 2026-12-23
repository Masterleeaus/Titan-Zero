> **Current scope (23 December 2026):** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md) and [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615) govern Learn → Launch → Operate → Expand → Automate → Scale. One native cleaning-business platform; independent Free and technical MVP gates remain separate from the Academy/launch/expansion commercial pilot. Historical evidence is not release certification.

# Marketing and Omnichannel Inbox — source boundaries

Issue #52 implementation pass: the authenticated server `GET /api/desk-mode` remains the sole mode discovery source. The server's `comms` mode contains two user-visible destinations: **Marketing** and **Omnichannel Inbox**. These are not independently authorized tenant identities.

- UI entry points: `/app/modes/marketing` and `/app/modes/inbox`.
- Inbox UI: `/app/chatbot-inbox`, behind `VITE_ENABLE_CHATBOT_INBOX=true` and authenticated mode lookup.
- The mode selector is URL-based so reloading a destination retains the selection. It never persists a company ID.
- Company identity and roles must be resolved by server auth/session middleware for all data operations; UI-only guards are not sufficient.
- The feature gate and mode guard return informative unavailable screens instead of accidentally advertising a working inbox.
- The existing server host-based module guards remain authoritative for guarded APIs.

**Not complete:** company-specific capability provisioning, authorized company switching, comprehensive server enforcement of every marketing/inbox API and a live channel integration test. This work does not close #52.

## Lifecycle context
Marketing supports first-customer and approved specialist-service acquisition (#772/#1119); Inbox supports enquiries and retention for active services. Preserve the existing server mode authority, consent and feature gates. Do not advertise unapproved services or treat a draft campaign as delivered.

## Host-bound availability

The client treats `source: "default"` as unverified. The server `/api/desk-mode` endpoint rejects unknown and repeated Host values with HTTP 404 before returning mode discovery. X-Forwarded-Host and browser-supplied company parameters are never sources of server authorization.
