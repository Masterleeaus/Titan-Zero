# Field Service Workforce hierarchy and role governance

Pinned donor: Masterleeaus/Titan-Zero-Field-Service-Workforce@e74cfa4523de1fc33fa7c7b867cc90accecc2923. All 40 files in hierarchy, decision, roles and contracts are preserved byte-for-byte (268,338 bytes). See SOURCE-MANIFEST.json.

## Integration routing
- #958: role/worker separation, staffing projections, integrity and certification, proposed delegation chains.
- #966/#931: decision-rights evaluation; decision rights do not confer tool authority. Existing approvals, entitlement, trust and budgets prevail.
- #870: call qualification, caller identity, recovery and channel/provider bindings. No phone/SMS effects enabled.
- #929: roster identity, role configuration, independent verification. Do not create duplicate staff or agent registries.
- #481: provenance and source census.

The exact source directory remains immutable. The native staffing adapter accepts explicit canonical role and company-bound agent records, rejects duplicate/foreign/unknown identity, and checks active staffing with donor role separation, integrity and staffing functions. It neither creates roles nor assigns agents. Paused/retired instances are excluded from active coverage; no assignment data or synthetic hierarchy is inferred. It is a tested adapter, NOT a mounted route; reconcile existing #1179 and #1184 before a single native UI connection. Remaining donor modules, including communication providers, five-tier graph and decision rules, are staged for dependency and policy reconciliation, not loaded by the native runtime. No parallel authority, database, new external calls or production activation.
