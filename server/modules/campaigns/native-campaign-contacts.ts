import {and,eq,isNull,sql} from "drizzle-orm";
import {campaigns,contacts,plans,type Contact,type InsertContact} from "@shared/schema";
import type {ParsedContact,CreateContactsForCampaignResult} from "../../services/contact-upload-service";
import type {ScopedCampaignContactTx as Tx} from "../../storage";
import {CONTACT_INSERT_RETAIN_RESULTS_THRESHOLD} from "../../utils/batch-utils";

export type NativeCampaignContactScope={companyId:string;actorId:string;campaignId:string};
export class CampaignContactRefusal extends Error {
  constructor(public readonly status:number,message:string){super(message);}
}
export function validCampaignContactId(value:unknown):value is string {
  return typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function campaignWhere(scope:NativeCampaignContactScope){
  return and(eq(campaigns.id,scope.campaignId),eq(campaigns.companyId,scope.companyId),eq(campaigns.userId,scope.actorId),isNull(campaigns.deletedAt));
}
async function lockCampaign(tx:Tx,scope:NativeCampaignContactScope,lock:"share"|"update"){
  if(!validCampaignContactId(scope.campaignId))throw new CampaignContactRefusal(404,"Campaign not found");
  const [campaign]=await tx.select({totalContacts:campaigns.totalContacts}).from(campaigns).where(campaignWhere(scope)).for(lock);
  if(!campaign)throw new CampaignContactRefusal(404,"Campaign not found");
  return campaign;
}
// These operations receive the already membership-locked transaction from the
// established legacy storage boundary. They never open an unscoped DB handle.
export async function authorizeCampaignContactsInTransaction(tx:Tx,scope:NativeCampaignContactScope):Promise<void>{
  await lockCampaign(tx,scope,"share");
}
export async function readCampaignContactsInTransaction(tx:Tx,scope:NativeCampaignContactScope):Promise<Contact[]>{
  await lockCampaign(tx,scope,"share");
  return tx.select().from(contacts).where(and(eq(contacts.companyId,scope.companyId),eq(contacts.campaignId,scope.campaignId)));
}
export class CampaignContactPlanLimitRefusal extends CampaignContactRefusal {
  readonly upgradeRequired=true;
  constructor(message:string,public readonly currentContacts:number,public readonly maxContacts:number){
    super(403,message);
  }
}
const MAX_ROWS=100000,CHUNK=500;
function isDialable(phone:string){const n=phone.replace(/\D/g,"").length;return n>=7&&n<=18;}
/** One transaction for authority, actual count, plan cap, all inserts and count update.
 * The owner/campaign row is locked before any data writes. Unlike the legacy
 * batch helper, one failed chunk rolls back every preceding chunk.
 */
export async function uploadCampaignContactsInTransaction(tx:Tx,scope:NativeCampaignContactScope,parsed:ParsedContact[]):Promise<CreateContactsForCampaignResult>{
  if(parsed.length>MAX_ROWS||parsed.some(row=>row.campaignId!==scope.campaignId))
    throw new CampaignContactRefusal(400,"Invalid campaign contact upload");
  const valid=parsed.filter(row=>isDialable(String(row.phone||"")));
  const skippedInvalid=parsed.length-valid.length;
    const campaign=await lockCampaign(tx,scope,"update");
    // A paid grant belongs to the company, not the signed-in person's account.
    // Match the native paid-plan authority and lock the exact current owner,
    // subscription and plan rows. Periods are UTC wall times; recheck actual time
    // after lock waits, matching migration 0077. Missing/ambiguous grants use active Free.
    const paid=(await tx.execute<{limit:number;name:string;subscriptionId:string}>(sql`SELECT p.max_contacts_per_campaign AS "limit",p.display_name AS name,s.id AS "subscriptionId"
      FROM public.user_company_memberships m
      JOIN public.users u ON u.id=m.user_id AND u.is_active IS TRUE AND u.is_deleted IS FALSE
      JOIN public.user_subscriptions s ON s.user_id=m.user_id AND s.company_id=m.company_id
      JOIN public.plans p ON p.id=s.plan_id
      WHERE m.company_id=${scope.companyId}::uuid AND m.role='owner' AND s.status='active'
      AND s.current_period_start<=(clock_timestamp() AT TIME ZONE 'UTC')
      AND s.current_period_end>(clock_timestamp() AT TIME ZONE 'UTC')
      AND p.is_active IS TRUE AND lower(p.name)<>'free' AND (p.monthly_price>0 OR COALESCE(p.yearly_price,0)>0)
      LIMIT 2 FOR SHARE OF m,u,s,p`)).rows;
    // WHERE may be evaluated before waiting for the subscription row's lock.
    // Recheck that exact already-locked grant against the database wall clock.
    // The owner, account, subscription and plan remain locked for this transaction.
    const current=paid.length===1&&(await tx.execute<{current:boolean}>(sql`SELECT
      (current_period_start<=(clock_timestamp() AT TIME ZONE 'UTC') AND
       current_period_end>(clock_timestamp() AT TIME ZONE 'UTC')) AS current
      FROM public.user_subscriptions WHERE company_id=${scope.companyId}::uuid AND id=${paid[0].subscriptionId}`)).rows[0]?.current===true;
    const plan=current?paid[0]:(await tx.select({limit:plans.maxContactsPerCampaign,name:plans.displayName})
      .from(plans).where(and(eq(plans.name,"free"),eq(plans.isActive,true))).for("share"))[0];
    if(!plan||!Number.isSafeInteger(plan.limit)||plan.limit<0)throw new CampaignContactRefusal(503,"Plan configuration not available");
    const count=await tx.execute<{total:string;scoped:string}>(sql`SELECT count(*)::text AS total,
      count(*) FILTER (WHERE company_id=${scope.companyId}::uuid)::text AS scoped
      FROM public.contacts WHERE campaign_id=${scope.campaignId}`);
    const total=Number(count.rows[0].total),scoped=Number(count.rows[0].scoped);
    // Do not silently adopt an unscoped/foreign row or rewrite disputed counters.
    if(!Number.isSafeInteger(total)||total!==scoped||campaign.totalContacts!==scoped)
      throw new CampaignContactRefusal(409,"Campaign contacts require count reconciliation");
    if(scoped+parsed.length>plan.limit) {
      const allowed=Math.max(0,plan.limit-scoped);
      throw new CampaignContactPlanLimitRefusal(`Contact limit exceeded. Your ${plan.name} allows maximum ${plan.limit} contacts per campaign. You can only add ${allowed} more contact(s).`,scoped,plan.limit);
    }
    const retain=valid.length<=CONTACT_INSERT_RETAIN_RESULTS_THRESHOLD;
    const created:Contact[]=[];
    let inserted=0;
    for(let i=0;i<valid.length;i+=CHUNK){
      const chunk: Array<InsertContact & {companyId:string}>=valid.slice(i,i+CHUNK).map(row=>({
        campaignId:scope.campaignId,companyId:scope.companyId,firstName:row.firstName,lastName:row.lastName,
        phone:row.phone,email:row.email,customFields:row.customFields,status:"pending"
      }));
      if(retain){const rows=await tx.insert(contacts).values(chunk).returning();if(rows.length!==chunk.length)throw new Error("Incomplete contact insert");created.push(...rows);}
      else await tx.insert(contacts).values(chunk);
      inserted+=chunk.length;
    }
    const updated=await tx.update(campaigns).set({totalContacts:scoped+inserted}).where(campaignWhere(scope)).returning({id:campaigns.id});
    if(updated.length!==1)throw new Error("Campaign contact count update failed");
    return {contacts:created,inserted,failed:0,skippedInvalid,resultsTruncated:!retain};
}
