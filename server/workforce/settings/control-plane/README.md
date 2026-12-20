# Field Service Workforce settings control-plane reuse

Pinned source: Masterleeaus/Titan-Zero-Field-Service-Workforce @ e74cfa4523de1fc33fa7c7b867cc90accecc2923, packages/settings/control-plane (tree 0e6d064e2af89c4adfdc69ee87792567624bc38e).

All 49 donor files were initially copied verbatim to source/ (218,469 bytes; commit `fab627d615496bb4bcce78094387f4e3cc3cd251`). The native lint gate required exactly 11 semicolon insertions in three modules. 46 files remain byte-identical; the three formatting-only exceptions are listed below. This is a bulk dependency-complete transfer, **not 49 active product features**. Preserve the source provenance; adapt behavior in native wrappers.

- Mounted: native-controls-explanation.mjs consumes settings-resolution (and scope) and approval-policy-settings for read-only provenance and protected-action explanations under the existing authenticated company-controls GET route. UI renders saved/default provenance. No writes or grants.
- Test exercised: settings-change-ledger redaction, workforce-global-defaults and mission-team-settings proposal-only invariants. Not mounted for settings writes or staffing.
- Remaining projectors, registry and contracts: candidate source for subsequent native integration; not runtime policy or commercial defaults.
- Browser settings storage adapter, AI language/action bridge and original index: retained for provenance, explicitly **not imported by native runtime**. No new browser storage, settings action executor or authority system.
- Native PostgreSQL, company policies, owner approvals, entitlement, budgets and governance remain canonical. Donor default values do not override them. Source-only tests are not deployment or release acceptance.

## Formatting-only compatibility

- `source/autonomy-settings-centre.mjs`: original donor blob `d21f013f5e4b090005d9c53df8489b8ba0e6ad97`, 2 inserted semicolon(s) only.
- `source/offline-synchronisation-settings.mjs`: original donor blob `31ac2491564eb12d730e0e0feb71dae0a0fd66f0`, 5 inserted semicolon(s) only.
- `source/privacy-data-settings.mjs`: original donor blob `87514ce02f765a54cf19490c6cf93ae63624f7e9`, 4 inserted semicolon(s) only.

No lint rule exemption or functional edit. Original bytes remain available at the pinned donor and initial transfer commit.
