# Native Field Workforce scheduling / capacity source

Pinned donor Masterleeaus/Titan-Zero-Field-Service-Workforce@e74cfa4523de1fc33fa7c7b867cc90accecc2923. 55 original files, including 21 historical test suites. Exact Git blob identities recorded in SOURCE-MANIFEST.json. Rebooking source and tests deliberately removed from this branch in favor of #1203 (30 originals). No duplicate source package.

- Scheduling starter contracts and proposal/state/matching/conflict/approval/observability/replay modules: #706/#489.
- Core workforce capacity, eligibility, skill/site, assignment hierarchy, escalation and offline restart: #706/#631/#794.
- Quote/dispatch proposal references: #876/#706. Existing quote/dispatch native writes remain canonical.
- Historical suites preserved unmodified. Some require legacy application paths, workforce graph, offline Jobs module (#1198/#1193), and recurrence handover dependency. Do not count them as executed. New native tests check exact source hashes and selected availability behavior.
- No mounted route or worker, scheduling writer, automatic approval, outreach or authority. Donor capacity defaults and scope permissiveness require explicit trusted native input validation before integration. Preserve canonical booking/visit/staff membership and owner controls. Source rights/Fabric and independent exact-head CI required before merge.
