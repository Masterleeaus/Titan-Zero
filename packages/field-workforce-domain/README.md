# Field Workforce domain migration

Owner-directed bulk migration of original TypeScript modules and tests from the pinned Field Service Workforce source. This package is not a second app, tenant authority or runtime. Source remains original; root build excludes packages until a canonical import is mounted. Dependency closure, original Vitest suite, rights review, target type compatibility (including Zod version), and mounted native workflow tests are outstanding. Donor is public under the same owner but no explicit donor license was found; do not infer MIT licensing or publish a release without owner confirmation of rights.

Routing: #1154 vehicle metrics; #1155 mileage/travel/location/geo; #1156 supply/job PO; #1157/#1160 job ledger/finance readiness/referral ROI; #1158 activities/business-day/day-draft/day-review/stop-interview; #1161 pricing settings; #1162 promise capture; #1164 payroll; #1165/#706 scheduling/work-order/visit/status; #800 completion/closeout; #1118 environmental/compliance review. Compare existing adapted PRs #1174/#1180 before mounting; do not replace hardened metric code blindly. Other verticals are out of delivery scope. Exact source paths and blob IDs are in SOURCE-MANIFEST.json.

This is a transferred source package, not production functionality. No new dependencies installed, schema modified, or route mounted.
