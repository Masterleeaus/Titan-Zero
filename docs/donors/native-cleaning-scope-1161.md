# Native cleaning scope (#1161)
Pinned donor e74cfa4523de1fc33fa7c7b867cc90accecc2923. Native behavioral adaptation, no duplicate transfer of #1183.
- apps/web/lib/pricing/price-book-repository.ts e4b07896: canonical service list and scoped template list, PostgreSQL only.
- apps/web/lib/pricing/cleaning-pricing.ts bd68a7f1 and cleaning-packages.ts 15c46a28: exact integer pre-tax tier preview uses native snapshotServicePrice, explicit incremental charges/minutes, minimum and recurring frequency rules. No deposit or tax claim.
- scope-templates/route.ts 9d658f09, packages/domain/src/scope.ts ea10c429: explicit scope task tiers, material inclusion and versioned configuration; no non-cleaning defaults.
- price-book/material-templates/route.ts 7b675851: selected-task material requirements, no inventory movement or purchase.
Four endpoints and native service workspace. Owner-only append of immutable template revisions, manager read/preview, company-scoped service version. Candidate migration and flags CLEANING_SCOPE_ENABLED / VITE_CLEANING_SCOPE_ENABLED default off. No quote write, no changed live pricing or settlement. Actual quote selection, immutable quote snapshot binding, tax, deposits, production rates, original test parity, rights/Fabric, migration registration, mounted browser/PG acceptance and independent CI remain outstanding. Do not activate or close parent.
