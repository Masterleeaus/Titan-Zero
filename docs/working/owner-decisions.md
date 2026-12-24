# Historical reference — superseded

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [roadmap #615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [workforce #489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [commercial catalogue #707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern. One cleaning-business operating system, native identity and PostgreSQL authority; Learn → Launch → Operate → Expand → Automate → Scale; three scoped portals and five delivery surfaces; 43 customer business roles; five pricing segments; independent zero-hosted Free WordPress plugin. Source inventory, dated evidence and legacy identifiers never authorize current product scope.

This earlier decision/planning note is retained in Git history, not as an active instruction or roadmap. [Original historical record at 2a4c02469a73](https://github.com/Masterleeaus/Titan-Zero/blob/2a4c02469a73970329986457193bc3b6a2a2e6f3/docs/working/owner-decisions.md). For implementation, use the current architecture and owning open issues. Preserve compatible evidence and exact source identifiers; never recreate retired products, identity or workforce structure.

---

## Archived pre-23 December implementation or decision record

> **Historical evidence; not current instruction, product scope, pricing, migration, authority or launch certification.** Preserve the original identifiers, commands, checks and decisions for traceability. Follow current architecture and verified owning issues above; no archived command grants permission to run or deploy anything.

> **Current product authority (19 December 2026):** [Titan Zero cleaning-business architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [MVP scope](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/MVP_SCOPE.md), and issues #615/#637. One native application; cleaning only; independent Free Scheduling & Enquiries Manager; governed hosted trials, paid Assistant/Team, Booking to Payment. Other verticals and superseded products are source material only. Historical technical evidence below is not a competing product roadmap. Public APIs and advanced P3 extensions are deferred.

**Historical decision log — superseded as product direction.** Preserve dated decisions as evidence; only the current architecture and open governing issues define implementation scope.

> **Supersession notice — 14 December 2026:** This file is a historical owner-decision log, not the current architecture authority. Earlier answers below include now-obsolete Central sign-in, Logto, multi-app hostname and product-scope assumptions. Do not use those statements as current instructions. The binding product decision is [Supercharged master roadmap #615](https://github.com/Masterleeaus/Supercharged/issues/615); the current first-release boundary is [docs/MVP_SCOPE.md](../MVP_SCOPE.md); deferred scope is [#637](https://github.com/Masterleeaus/Supercharged/issues/637). Supercharged alone owns user auth/tenancy; `titanzero.io` is public and `titanzero.pro` is platform/login. Central/Logto are retired from the target architecture.

# Open owner decisions

Date: 2026-11-15
Status: list only. No decision is made here. Each item waits for the owner.

## Answers found on 2026-12-13

The owner asked for earlier answers to be found before anything is asked again. These come from the owner's own messages in earlier chats and in this file. Each is applied in code or on its issue.

- B1 and #133 (history rewrite): no history purge. Rotate, don't rewrite (owner, 2026-11-18, same as the Scheduled repo). #133 closes without a rewrite.
- C1 and #2 (webhook secrets): rotated (owner, 2026-11-15). The files are untracked and the secret scan runs in CI.
- #319 (Plivo routing): close on the local route tests, no Plivo sandbox (owner, 2026-11-18).
- #324 (widget config with no Origin): keep closed on the existing fix and tests (owner, 2026-11-18).
- #343 and #472 (appointment secrets in URLs): stop using URL-secret routes and remove the legacy URL-token routes now (owner, 2026-11-18). Done on 2026-12-13: the appointment and play-audio token routes and the `APPOINTMENT_WEBHOOK_ALLOW_URL_TOKEN` flag are gone.
- A1 (company_id on shared tables): database rules, PostgreSQL row-level security (owner, 2026-12-13). Migration 0031 covers 172 tables.
- C2 (demo call cap): 30 seconds (owner, 2026-11-15). `DEFAULT_DEMO_SECONDS_LIMIT = 30`.
- B15 (`hasHumanAgents`): defaults to allow (owner, 2026-11-08).
- B13 (Cal.com versions, O-10): checked against Cal.com's own API docs on 2026-12-13. List bookings must send `2026-05-01`; create and cancel use `2026-02-25`. The code matches.
- B12 (voice credit rate, O-05): decided on 2026-12-13 for review. The rate is the admin setting `credits_per_minute` (default 1), editable without a code change.
- B14 (public webhook URL, O-24): the previously recorded `app.*at.work` hostnames and Central sign-in statement are historical and superseded. Current public site is `titanzero.io`; the single Supercharged platform/login entry is `titanzero.pro`. Do not use separate Sorted/Scheduled/Skilled app hostnames or Central/Logto sign-in as current configuration.
- #395 (counsel review of the Apache NOTICE for copied Mastra files): done about a month before 2026-12-13 (owner, 2026-12-13: "Lawyers check is done a month ago"). #395 closes on that.
- #383 (MCP server): internal-only at first. Read-only tools first; write tools only through the approval gate; gate G5 security review before anything wider (owner, Mastra integration plan chat). The route stays behind `VOLTAGENT_MCP_ENABLED` and is not public.
- #556 opt-out scope (decided by Claude, 13 December 2026, for review): a STOP by SMS, WhatsApp or on a call suppresses that number on all three phone channels, as the issue asks, replacing the earlier per-channel rule. A START still lifts only the channel it came in on. An escalation (a person asked for, urgent, or a complaint) opens a handoff for the thread, and no automated callback or booking goes ahead until a person closes it.
- #359 Zapier, Make and n8n bridge (owner approved 13 December 2026, signed requests only): the one public address is POST /api/bridge/<company>/<bridge>. It takes only requests signed with the bridge's own secret (HMAC-SHA256 over the exact body, a timestamp within five minutes, and no repeated signature); everything else gets 401. Decided by Claude, for review: an admin creates each bridge in the app and the secret is shown once and stored only sealed; a bridge may call only the actions it lists; the app's own action is lead.create, which puts the enquiry in a new company lead inbox and treats the Zapier request id as the lead's reference, so a retried step never makes a second lead; booking.created goes out signed with the same secret, only to https addresses, through the client that refuses internal addresses, and carries the booking time, status and the customer's name, email and phone so the scenario can use them. A company can have up to 20 bridges.
- #358 lead sources (decided by Claude, 13 December 2026, for review): website widget bookings and Google Business Profile enquiries go into the same company lead inbox as Zapier and Make leads. Hipages, Oneflare and Airtasker have no public lead API (Oneflare now redirects to Airtasker), so their emails come in through a Zapier or Make link with an origin label from a fixed list. The same customer is matched by email, or by phone when there is no email, and each later lead points at that customer's first lead; leads are linked, not merged, so nothing is lost. A website form posts through a signed link from the site's server rather than a new public address. The inbox and links screen is under Lead inbox in the menu.
- #383 read tool set (decided by Claude, 13 December 2026, for review): the first read tools are `approvals.pending`, `connectors.health` and `workforce.agents`. Each returns fixed fields only, never approval parameters or sealed credentials, at most 100 rows. Write tools need an approval record for `mcp:<tool>` that is approved, unexpired, bound to the same parameters hash and company, and it is used up on the first call.
- #383 internal route (decided by Claude, 14 December 2026, for review): the internal MCP server is one admin-only JSON-RPC path, `POST /api/internal/mcp`, mounted only when `VOLTAGENT_MCP_ENABLED` is exactly `true`. It needs a signed-in admin of the company and lists the three read tools only. The Gate G5 route review is in `docs/security/VOLTAGENT_G5_REVIEW.md`.
- #553 (contact consent): consent is stored per company in `comms_consent_events` (migration 0033, append-only, row-level security). A customer who gives an email address when booking is recorded as an email opt-in for booking messages. The inbox and reminder gates read durable suppression and consent from PostgreSQL (decided 2026-12-13 to proceed).
- AI provider and hosting: Supercharged handles all AI requests for the platform, and the AI service is hosted in the US and Australia (owner).

## Count

- Total open decisions: 25
- (a) Blocks production: 3
- (b) Blocks a feature or cleanup: 15
- (c) Can be closed (answered or decided earlier): 7

## How to use this page

Work through one item at a time. Each item gives the question, the options, a recommendation, and what it blocks. Where a brief or PR gives a recommendation, it is copied. Where none exists, the recommendation is marked as a suggestion.

Decision PRs (all drafts, none merged):

- #241 Central decision brief (source for A2, B2 to B6)
- #244 Brand rename (source for B10, B11)
- #245 Widget tenancy brief (source for A3, B7 to B9)
- #246 History removal plan (source for B1)

Not yet on GitHub: the voice provider brief. Branch `claude/sprint-voice-brief` is not on origin, so its file was not read. Its decisions are not listed here.

---

## (a) Blocks production (3)

### A1. Approach for company_id on shared tables

- Question: Which approach adds company_id to every company-owned table?
- Options: The issue does not list options. It asks the owner to choose and log the approach with a date.
- Recommendation: none written. Owner to choose.
- Blocks: #250, #251, #252, #253, #254 and #51.

### A2. Storage for four in-memory records

- Question: Keep the four in-memory stores (processed event ids, processed-event set, single-use nonce ledger, pending sign-ins) in memory, or move them to Postgres?
- Options:
  - Keep in memory. Fine for one staging process only. A restart forgets them, so an event can apply twice and a sign-in in progress is lost.
  - Durable Postgres table, one per store, with the claim in the same transaction as the handler. Needs an additive, reversible migration.
- Recommendation: durable Postgres, before any production use or a second server. Keeping memory is acceptable on staging only if it is written down as a limit. Decide all four together.
- Blocks: #53, #193, #195, #196 (production use).
- Source: #241, decision D3.

### A3. Fix widgets that were created without a company

- Question: May we make new widgets save their company, and fill it in on old widgets?
- Options:
  - Yes, now. This is additive. It stops the 403 on session end and appointment booking for widgets made today.
  - Wait until the full widget decision (B7 to B9) is made.
- Recommendation: yes, now. It needs no product decision.
- Blocks: #127. Live widgets currently fail on session end and booking.
- Source: #245.

---

## (b) Blocks a feature or cleanup (15)

### B1. Remove committed secret files and archives from git history

- Question: Approve rewriting git history to remove six paths, and the force-push that follows?
- Options:
  - Remove only the two secret files (required by #2).
  - Remove all six: the two secret files, plus two zip archives, a third zip and a log (recommended by #133).
  - Rewrite every branch, or only main. The plan says every branch.
- Recommendation: remove all six and rewrite every branch, as the plan says. Run the content scan first. It has not been run yet.
- Blocks: #133 (history part), #2 (step 4, only if the repo is shared outside the team). The 17 open PRs must be rebased after.
- Source: #246.

### B2. Signature check for Central outbox events (D1)

- Question: Which signature check do Central events use?
- Options:
  - A: HMAC over the raw body, header `t=<unix>,v0=<hex>`.
  - B: HMAC over the canonical JSON of the envelope (sorted keys, signature removed).
- Recommendation: B, but only if Central's signer or its EVENTS.md confirms canonical JSON. Keep one verifier, not two.
- Blocks: #53, #193, #195, #196.
- Source: #241, D1.

### B3. Feature flag reader (D2)

- Question: Which flag reader do we keep?
- Options:
  - A: read a local snapshot. Nothing creates the snapshot today.
  - B: call Central's flag endpoint, 1 second timeout, 60 second cache, default on failure.
- Recommendation: B. The endpoint path in code is assumed, not checked against live Central.
- Blocks: #53, #196.
- Source: #241, D2.

### B4. Membership check: live or cached (D4)

- Question: Ask Central on every request, or cache membership?
- Options:
  - A: ask Central every time. Revocation is immediate. Users are locked out if Central is down.
  - B: cache membership with a maximum age. Users keep working through a short outage. Revocation takes effect after the age limit.
- Recommendation: B, with a 5 minute limit as a start (suggested). Fail closed after the limit. The limit is the owner's value.
- Blocks: #195.
- Source: #241, D4.

### B5. Which token claim holds the company id (D5)

- Question: Which claim name carries the company id?
- Options:
  - A: the claim name Central declares in its contract.
  - B: a name agreed with the Central operator, separate from the org claim.
- Recommendation: A. Confirm the exact name with the Central operator. Do not add a default in code.
- Blocks: #195 and staging sign-in tests.
- Source: #241, D5.

### B6. Which config names to keep (D6)

- Question: Which set of sign-in config names do we keep?
- Options:
  - `central-sso` names: `CENTRAL_OIDC_ISSUER`, `CENTRAL_OIDC_CLIENT_ID`, `CENTRAL_OIDC_CLIENT_SECRET`.
  - `central-oidc` names: `CENTRAL_ORIGIN`, `TITAN_DESK_OIDC_CLIENT_ID`, `TITAN_DESK_OIDC_CLIENT_SECRET`.
- Recommendation: keep the `central-sso` names. Retire the other set together with B2 and B3.
- Blocks: #53, #193.
- Source: #241, D6.

### B7. Should widgets belong to a company

- Question: Should website widgets belong to a company instead of one user?
- Options:
  - A: company scope. Add a migration, back-fill, and filter the dashboard by company.
  - B: keep user scope and accept the gap. New widgets keep failing on the public side.
- Recommendation: A, in two parts. Part 1 is A3. Part 2 waits for B8 and B9.
- Blocks: #127.
- Source: #245.

### B8. Which company a widget uses when a user has several

- Question: When a user belongs to several companies, which company does a widget get?
- Options: the user's primary company (`users.company_id`), or ask on each request.
- Recommendation: the primary company (suggested default in #245).
- Blocks: #127 part 2.
- Source: #245.

### B9. Can other people in the same company see widgets

- Question: Can other users in the same company see and edit a company's widgets?
- Options:
  - Everyone in the company can see and edit. Admins only can delete.
  - Only the owner user can see and edit (today's behaviour).
- Recommendation: everyone in the company sees and edits; only admins delete (suggested default in #245).
- Blocks: #127 part 2.
- Source: #245.

### B10. Package name `agentlabs`

- Question: Rename the package from `agentlabs` to Supercharged?
- Options:
  - Keep `agentlabs`. pm2 and install docs depend on it.
  - Rename, and update pm2 and install docs in the same change.
- Recommendation: keep it until pm2 and install docs can change together (suggested). #244 leaves this as an owner decision.
- Blocks: #54 and PR #244.
- Source: #244.

### B11. Keep vendor name and copyright text

- Question: Keep the Diploy and Envato copyright headers, the `Diploy - AgentLabs` notice, and the storage keys and DOM prefixes as they are?
- Options: keep them (as #244 does), or change them.
- Recommendation: keep. They are legal attribution or compatibility. Owner to confirm.
- Blocks: #54, #37 and PR #244.
- Source: #244.

### B12. Voice credit rate (O-05)

- Question: What is the voice credit rate?
- Options: the owner gives the value. It lives in the external Entity driver, not in this repo.
- Recommendation: none. Set it before voice billing is turned on.
- Blocks: the voice feature in #26.

### B13. Cal.com list-bookings API version (O-10)

- Question: Is `2026-05-01` the correct Cal.com version?
- Options: confirm it, or give the right version. No official source in the repo confirms it. Create and cancel have the same gap.
- Recommendation: owner checks Cal.com's current docs and confirms (suggested).
- Blocks: Cal.com list, create and cancel in #26.

### B14. Public webhook URL (O-24)

- Question: What is the public webhook URL?
- Options: confirm one URL, or give a different one.
- Recommendation: confirm before any provider is set up.
- Blocks: channel providers in #22, #24 and #26.

### B15. Human-agent rule (`hasHumanAgents`)

- Question: Does `hasHumanAgents` mean an active agent-role user? Which plan field should be added?
- Options: confirm the definition as written, or change it.
- Recommendation: confirm it, and add the plan field when one exists.
- Blocks: chatbot handoff to a human in #26.

---

## (c) Can be closed (7)

These are answered or decided earlier. The owner closes each issue.

- C1. #2 webhook secrets. Owner confirmed the secrets are rotated (answered 2026-11-15). Close after the change that stops tracking the files is merged. The history part is B1.
- C2. #26 demo call cap. Stays at 30 seconds (answered 2026-11-15). Close this item.
- C3. #51 split. Split into #250 to #254 (answered 2026-11-15). #51 can be closed as the parent. The company_id approach is still A1.
- C4. Chatbot tables get row-level security (answered 2026-11-15). Link to #251 (RLS migrations).
- C5. #130 membership table or company_id column. Decided earlier. The chosen option is not written in the issue. Owner to add it there, then close.
- C6. #131 unnumbered `add_missing_columns.sql`. Decided earlier. Same gap. Owner to add the choice to the issue, then close.
- C7. #132 database for the boot check. Decided earlier. Same gap. Owner to add the choice to the issue, then close.

---

## Not in this list

- Checks listed in #26 (channel webhooks against real providers, full boot with a database, full `tsc`) are tasks, not decisions.
- Vertical audits (#168 to #176) and code-quality items (#15, #17, #122, #129) have no owner decision in their text.
