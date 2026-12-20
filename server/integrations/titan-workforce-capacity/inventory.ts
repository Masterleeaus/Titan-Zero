// Source: Titan-Zero-Field-Service-Workforce e74cfa4523de1fc33fa7c7b867cc90accecc2923
// Original path: packages/titan-platform/src/workforce-capacity/inventory.ts; donor blob dc61eb15d803b3f662bd70a012471d04b1ef6eb6.
// Advisory integration candidate; not an execution or authority boundary.
export const WORKFORCE_CAPACITY_REUSE_INVENTORY = Object.freeze({
  schema: 'titan.workforce.capacity-reuse-inventory.v1',
  canonical_company_boundary: 'company_id',
  metric_role: 'derived_measurement_only',
  donors: Object.freeze([
    'ported/titan-workforce/capacity/workload-capacity-runtime',
    'ported/titan-workforce/scheduling/worker-availability-capacity-state',
    'ported/titan-workforce/supervision/supervisor-runtime',
    'ported/titan-intelligence/trust/evidence-quality-engine',
    'ported/TITAN-ZERO-WORKFORCE-PASS20-WORKLOAD-CAPACITY-ENGINE.json',
    'TZ-NEXT-004 assignment-offline-restart-runtime',
    'Titan AI Workforce queue-resilience/backpressure semantics',
  ]),
  canonical_metrics: Object.freeze([
    'concurrency',
    'queue_depth',
    'time_budget',
    'cost_budget',
    'availability',
  ]),
  duplicates_observability: false,
  changes_business_truth: false,
  automatic_reassignment: false,
  execution_permitted: false,
  grants_authority: false,
});
