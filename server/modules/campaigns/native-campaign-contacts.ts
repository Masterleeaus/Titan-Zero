import {and,eq,isNull,sql} from "drizzle-orm";
import {campaigns,contacts,type Contact,type InsertContact} from "@shared/schema";
import type {ParsedContact,CreateContactsForCampaignResult} from "../../services/contact-upload-service";
import type {ScopedCampaignContactTx as Tx} from "../../storage";
import {readLockedNativeCompanyCampaignPlan} from "./native-campaign-company-plan";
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
    const plan=await readLockedNativeCompanyCampaignPlan(tx,scope.companyId);
    if(!plan||!Number.isSafeInteger(plan.contactsLimit)||plan.contactsLimit<0)throw new CampaignContactRefusal(503,"Plan configuration not available");
    const count=await tx.execute<{total:string;scoped:string}>(sql`SELECT count(*)::text AS total,
      count(*) FILTER (WHERE company_id=${scope.companyId}::uuid)::text AS scoped
      FROM public.contacts WHERE campaign_id=${scope.campaignId}`);
    const total=Number(count.rows[0].total),scoped=Number(count.rows[0].scoped);
    // Do not silently adopt an unscoped/foreign row or rewrite disputed counters.
    if(!Number.isSafeInteger(total)||total!==scoped||campaign.totalContacts!==scoped)
      throw new CampaignContactRefusal(409,"Campaign contacts require count reconciliation");
    if(scoped+parsed.length>plan.contactsLimit) {
      const allowed=Math.max(0,plan.contactsLimit-scoped);
      throw new CampaignContactPlanLimitRefusal(`Contact limit exceeded. Your ${plan.name} allows maximum ${plan.contactsLimit} contacts per campaign. You can only add ${allowed} more contact(s).`,scoped,plan.contactsLimit);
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
