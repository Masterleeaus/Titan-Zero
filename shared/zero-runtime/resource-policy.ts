/** Pure policy contract. Host must derive trusted grants, funding and reservations.
 * This is not authentication, an accounting ledger, or an execution authorization.
 */
export type Plan = "free" | "plus" | "team" | "enterprise";
export type Resource = "local" | "user-provider" | "hosted-compute" | "hosted-storage" | "hosted-ai" | "hosted-job";
export type Funding = "none" | "user-free-quota" | "user-subscription" | "user-api" | "titan";
export type Request = {
  plan: Plan;
  resource: Resource;
  funding: Funding;
  providerAuthorized?: boolean;
  userConsent?: boolean;
  withinUserQuota?: boolean;
  userSpendApproved?: boolean;
  trustedHostedGrant?: boolean;
  budgetReserved?: boolean;
};
export type Decision = { allowed: boolean; reason: string };
const allow = (reason: string): Decision => ({ allowed: true, reason });
const deny = (reason: string): Decision => ({ allowed: false, reason });
export function admitResource(r: Request): Decision {
  if (!["free", "plus", "team", "enterprise"].includes(r.plan)) return deny("unknown_plan");
  if (r.resource === "local") return r.funding === "none" ? allow("device_only") : deny("invalid_local_funding");
  if (r.resource === "user-provider") {
    if (!r.providerAuthorized || !r.userConsent) return deny("provider_not_authorized");
    if (r.funding === "user-free-quota" || r.funding === "user-subscription") {
      return r.withinUserQuota ? allow("user_allowance") : deny("allowance_exhausted");
    }
    if (r.funding === "user-api") return r.userSpendApproved && r.withinUserQuota ? allow("user_funded") : deny("user_budget_missing");
    return deny("invalid_user_funding");
  }
  if (!["hosted-compute", "hosted-storage", "hosted-ai", "hosted-job"].includes(r.resource)) return deny("unknown_resource");
  if (r.plan === "free") return deny("free_hosted_resource_forbidden");
  if (r.funding !== "titan" || !r.trustedHostedGrant || !r.budgetReserved) return deny("hosted_grant_or_budget_missing");
  return allow("funded_hosted_resource");
}
