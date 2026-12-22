# Field day native integration (#1158)
Pinned donor e74cfa4523de1fc33fa7c7b867cc90accecc2923; #1204 preserves originals, no duplicate source transfer.
- packages/domain/src/day-review.ts ee40a8da: gap detection adapted to union of scheduled intervals, no inferred labor.
- apps/web/lib/my-day/visit-hero.ts 1f69425a: active/overdue/upcoming priority, canonical assignments only; no direct start or completion.
- apps/web/lib/day-review/group-visits.ts 666fc491: group by canonical job ID, not inferred property names.
- apps/web/lib/day-review/close-status.ts a8c13055 and my-day/day-setup.ts 3a28e491: review/overview UI, explicit unknown sibling ledger evidence; no close or setup writer.
- apps/web/app/app/my-work/TodayTimeline.tsx and day-review views: planned vs recorded events, clipped day windows, grouped work and review panels.
Existing My Visits remains the only visit writer. GET /api/desk/business/my-day uses existing live membership, actor and company, one bounded PostgreSQL statement, explicit requested IANA date range, no additional data authority or migration. Feature gates FIELD_DAY_ENABLED/VITE_FIELD_DAY_ENABLED default off. No GPS, payroll, expense, time-clock or offline queue authority. Manager-wide review, durable close/reopen, attendance/travel/expense and offline reconciliation need sibling integrations and explicit approvals; rights/Fabric and exact-head CI/mounted acceptance remain required. Do not close #1158 or activate before release.
