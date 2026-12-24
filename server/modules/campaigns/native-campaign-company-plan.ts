import {and,eq,sql} from "drizzle-orm";
import {plans} from "@shared/schema";
import type {ScopedCampaignContactTx as Tx} from "../../storage";

/** Exact company-bound native paid grant, matching migration 0077. Do not use
 * the actor's account-global plan or an unrelated subscription. Lock the
 * selected owner, account, plan and subscription, then recheck UTC wall time. */
export async function readLockedNativeCompanyCampaignPlan(tx:Tx,companyId:string){
  const paid=(await tx.execute<{contactsLimit:number;campaignsLimit:number;name:string;subscriptionId:string}>(sql`SELECT
    p.max_contacts_per_campaign AS "contactsLimit",p.max_campaigns AS "campaignsLimit",p.display_name AS name,s.id AS "subscriptionId"
    FROM public.user_company_memberships m
    JOIN public.users u ON u.id=m.user_id AND u.is_active IS TRUE AND u.is_deleted IS FALSE
    JOIN public.user_subscriptions s ON s.user_id=m.user_id AND s.company_id=m.company_id
    JOIN public.plans p ON p.id=s.plan_id
    WHERE m.company_id=${companyId}::uuid AND m.role='owner' AND s.status='active'
    AND s.current_period_start<=(clock_timestamp() AT TIME ZONE 'UTC')
    AND s.current_period_end>(clock_timestamp() AT TIME ZONE 'UTC')
    AND p.is_active IS TRUE AND lower(p.name)<>'free' AND (p.monthly_price>0 OR COALESCE(p.yearly_price,0)>0)
    LIMIT 2 FOR SHARE OF m,u,s,p`)).rows;
  const current=paid.length===1&&(await tx.execute<{current:boolean}>(sql`SELECT
    (current_period_start<=(clock_timestamp() AT TIME ZONE 'UTC') AND
     current_period_end>(clock_timestamp() AT TIME ZONE 'UTC')) AS current
    FROM public.user_subscriptions WHERE company_id=${companyId}::uuid AND id=${paid[0].subscriptionId}`)).rows[0]?.current===true;
  if(current)return {...paid[0],paid:true};
  const [free]=await tx.select({contactsLimit:plans.maxContactsPerCampaign,campaignsLimit:plans.maxCampaigns,name:plans.displayName})
    .from(plans).where(and(eq(plans.name,"free"),eq(plans.isActive,true))).for("share");
  return free?{...free,paid:false}:null;
}
