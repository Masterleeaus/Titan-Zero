# Native procurement package — #1156 / #928
Source snapshot: Titan-Zero-Field-Service-Workforce e74cfa4523de1fc33fa7c7b867cc90accecc2923.

This is a native behavioral adaptation, not a copied Next.js app, alternate schema or separate workforce runtime. Existing inventory_items, job_material_lines, purchase_orders and supplier_bills are the only records used.

| Donor | Native disposition |
| --- | --- |
| apps/web/lib/materials/catalog.ts and apps/web/app/api/v1/materials/route.ts | Adapt searchable material catalogue and manual stock count; no last-paid price fields yet. |
| apps/web/app/app/materials/MaterialsCatalogClient.tsx | Adapt company-scoped material interface into StockPanel. |
| apps/web/app/api/v1/jobs/[id]/materials/route.ts | Adapt job-specific buy-list read/create/manual status, native work-order lock and permission boundary. |
| packages/inventory/runtime/reorder-recommendations.mjs | Adapt threshold and review-only proposals using exact decimal stock values. |
| packages/domain/src/supply.ts | Adapt shortage and linked receipt review; no stock reservation or automatic procurement. |
| packages/domain/src/job-po.ts | Defer short job-number conversion; no alternate canonical identifier. |
| apps/web/lib/materials/catalog-sql.ts | Reject duplicate dialect/storage adapter; native PostgreSQL only. |
| packages/domain/src/job-materials.ts | Reject construction defaults, keep owner-entered cleaning materials. |
| apps/web/lib/materials/hd-import.ts | Defer US retailer import. |

## Mounted surfaces
Server registers /api/desk/business/procurement under PROCUREMENT_ENABLED=true; client /app/procurement and manager navigation under VITE_PROCUREMENT_ENABLED=true. Both flags default off. Existing businessHandler and withTenant pin company, actor and current owner/admin membership. Candidate migration extends scoped access to four existing tables, with a restrictive tenant fence and action-limited transactional audit receipt. No migration number/runner changes in this PR; coordinate independent registration and deployment after test acceptance. No direct payment, sent order or automatic stock movement.

## Data and lifecycle constraints
- Fixed-scale decimal quantities; exact CAS revision on stock/status changes; explicit stable creation IDs and replay checks.
- Manual buy-list status records are not proof of a purchase, stock reservation, deduction or completion.
- Bill supplier/reference duplicate checks serialize the native writer; compare linked order as advisory only. Existing supplier bill/order tables lack currency and settlement evidence; no amount is treated as payable or paid.
- Uncertain save confirmation blocks further writes in the same workspace session pending record reconciliation.
- Do not count this draft as full procurement, release, parity or rights verification.

## Remaining acceptance
Independently clear source rights, run exact-head CI and real PostgreSQL candidate test, register/rollback-review migration in coordinated order, run authenticated mounted browser scenario and inspect real permissions. Add receipt line identity, currency, stock movement ledger, supplier preferences, product safety, purchase price observations, allocation/consumption, field-member workflows and financial reconciliation in subsequent owning slices. No external transfer or supplier action without current owner authorization.

### Material-create replay and readiness

The #1156 candidate migration exposes fixed native database commands rather than table writes. Each mutation checks the pinned tenant and the trusted HTTP actor’s live owner/admin membership. The app role can read scoped records but cannot directly insert, update or delete them or append standalone audit records. The material-create command records the normalized accepted material-create input and original response in an append-only receipt. The scoped job lock serializes same-job writes; the receipt and existing audit succeed or roll back with creation. An exact retry can return the original response after status changes or job closure. Unproven legacy rows and changed requests remain conflicts; replay is not a read of the current row.

Readiness compares recorded stock against combined same-item demand for the whole canonical job, excluding lines marked not needed. Search and pagination only filter the displayed lines. This remains advisory, counts recorded quantities only, and neither reserves stock nor compares demand from other jobs. The migration remains unregistered and both feature flags remain default-off.
