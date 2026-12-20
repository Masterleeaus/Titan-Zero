# Native reporting package (#1160 / #927)
Source pinned to Masterleeaus/Titan-Zero-Field-Service-Workforce e74cfa4523de1fc33fa7c7b867cc90accecc2923. Original native adaptations of behavior, not wholesale source copies; donor rights/Fabric intake remain open.

| Donor | Destination |
|---|---|
| apps/web/lib/reports/month-range.ts (60b83198) | period.mjs, validated explicit UTC half-open month |
| apps/web/app/app/reports/queries.ts (f5e37da7) | summary-store.mjs, canonical native tenant invoice/receipt/job/quote/visit queries |
| apps/web/lib/reports/profitability.ts (11578581), commercial-profitability.ts (5f7c3040) | financial-projection, contribution-store; reuse existing getJobFinancialSummary and unknown cost semantics; no mixed currencies or invented expense/mileage |
| reports/sections/InvoiceAgingSection.tsx (9acd2fd0) and OperationsSection.tsx (69b2ff9f) | AgeingReport, OperationsReport and StaffReport |
| apps/web/lib/reports/export.ts (fb254b59) | bounded receipt evidence, summary/page CSV with formula protection, blank unknowns and explicit units |
| reports/sections/FinancialSection.tsx and EstimateMarginsSection.tsx | FinancialReport and ContributionReport, current native cost evidence |

The existing mounted Analytics destination offers a new company-manager business reports panel when VITE_NATIVE_REPORTS_ENABLED is true. Native read-only routes under /api/desk/business/reports mount only when NATIVE_REPORTS_ENABLED is true. Neither default is enabled. No migration, new scheduler, business-money mutation, automatic accounting export, paid AI call or provider data. Current receivables ageing is not historical as-of period; receipt records are not bank settlement. UTC is explicit pending company-zone authority. Staff planned workload is not actual clock time. Current job assessments are read sequentially; no period-close aggregate from partial pages. No gross contribution asserted where costs are unknown.

Remaining: independently verified currency/receipt and ledger acceptance, expenses and time-clock integration, local business timezone period semantics, referral and pricing health, approved period-close/reopen lifecycle, full accountant export, pagination snapshot integrity, live mounted PostgreSQL/browser validation and exact-head CI. No issue closure or deployment until gates met.
