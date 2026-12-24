# Titan Zero UX acceptance

> **Current architecture — 23 December 2026:** [Final architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489), [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707). One native cleaning-business operating system; six stages, three portals/five surfaces, 43 customer roles, five commercial segments. Historical source and compatibility names are not current architecture.

Scope: native Titan Zero MVP, one app. Scheduling & Enquiries Manager connected mode remains a separate plugin acceptance surface. This is a test checklist, not a release certificate. Record exact merged main SHA, staging build, date, role, device, result and evidence for each item in #473 before launch.

## Integration sequence

- #1020: business-first dashboard, shared feature registry, setup progress; independently review and promote draft after acceptance.
- #1036: related record links and invoice candidate handoff.
- #1040: intelligence workspace and existing Assistant, Smart Tasks and Agent Teams navigation.
- #1042: shared visual defaults and responsive controls.
- Legacy sidebar route reconciliation: verify remaining links, no new privilege grants.
- After #1020 and #1040 are merged, add the native Intelligence Workspace registry/sidebar entry with verified owner/admin/member visibility. Never link to an unmounted route.
- Refresh all checks against the actual integrated main, not just individual PR heads.

## Mounted acceptance (not yet verified)

| Scenario | Expected result |
| --- | --- |
| Native owner/admin home | Business shortcuts, bounded live counts, setup progress, working navigation; legacy metrics remain accessible |
| Native member and legacy team session | Only role-appropriate links and authorized records; no native manager access granted by UI |
| Company switch, expired session and failed API | Old records disappear; failure is not displayed as zero or completed setup |
| New business | Resume first missing service/hours step, editable defaults, explicit price/hours confirmation; optional review can be skipped |
| Existing business | Reminder preference is company/user scoped; missing essential setup stays discoverable |
| Quote/customer/job/invoice links | Exact authorized customer/quote/invoice records open; bounded job miss is explained |
| Booking to quote | Verify canonical booking linkage, current version and explicit customer match; do not assume booking contact is already CRM customer |
| Invoice candidate | Only completed eligible work can be selected and submitted; no automatic issue or payment |
| Intelligence | Existing scoped Assistant read/draft, Smart Task settings and Agent Team roster reachable; product level is not a subscription grant |
| Smart Task and team operation | Real enabled outcomes, history, approval, pause, failure and safe retry; #732/#489/#613/#722 own underlying functionality |
| Mobile and desktop | 320, 375, 768 and 1440 CSS px; inspect sidebar, dialogs, forms, cards and long content; no hidden necessary actions |
| Keyboard and reduced motion | Visible focus, logical order, dialog focus/close/return, editing shortcut does not intercept text entry |
| Themes | Default light/dark and configured brand overrides; text, controls, error states, focus and actual rendered contrast |
| Loading, empty, errors | Honest messages, reachable retry and no false completed status |

## Explicit residual gaps

- Legacy API Keys and Team Management links were unmounted; safe permission-aware dedicated access or native migration is still required for legacy grants. Do not redirect these grants to generic Settings as a shortcut.
- Historical job deep links are limited by the existing 100-record list. Exact job lookup needs an authorized canonical endpoint.
- Booking-to-quote and customer-prefill require verified booking/customer association; no inferred identity or duplicate writer.
- Sidebar intelligence entry requires both route and registry changes to be integrated.
- Browser and staging evidence, full merged-main CI and independent review remain release gates; source assertions and default colour calculations alone do not prove accessibility or functionality.

- Verify the same permission-scoped proposals and receipts across Cockpit, role PWA, swipe/feed, inbox and verified messaging; no sensitive direct swipe or stale mutation. Verify explicit five-segment plan and pack grants under #707 and earned-autonomy gates #1381.
