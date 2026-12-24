import {sql} from "drizzle-orm";
import type {ScopedCampaignContactTx as Tx} from "../../storage";
import {authorizeCampaignContactsInTransaction,CampaignContactRefusal,type NativeCampaignContactScope} from "./native-campaign-contacts";

// Explicit bounded read. Do not silently truncate and misstate lead counts.
export const MAX_CAMPAIGN_HISTORY_ROWS=10000;
type HistoryRow = {
  id:string;contactId:string|null;status:string|null;duration:number|null;
  startedAt:string|null;endedAt:string|null;classification:string|null;sentiment:string|null;engine:string;
  name:string|null;phone:string|null;email:string|null;
};
export type ScopedCampaignHistoryRow=Omit<HistoryRow,"name"|"phone"|"email">;

// Four native sources, all explicitly scoped before aggregation. A linked
// contact is evidence only if its company AND campaign match; mistyped or
// foreign references fail closed rather than leaking another contact.
async function historyRows(tx:Tx,scope:NativeCampaignContactScope,includeContactFields:boolean):Promise<HistoryRow[]> {
  await authorizeCampaignContactsInTransaction(tx,scope);
  const result=await tx.execute<HistoryRow>(sql`WITH history AS (
    SELECT id,contact_id,status,duration,started_at,ended_at,classification,sentiment,'elevenlabs'::text AS engine FROM public.calls
    WHERE company_id=${scope.companyId}::uuid AND user_id=${scope.actorId} AND campaign_id=${scope.campaignId}
    UNION ALL
    SELECT id,contact_id,status,duration,started_at,ended_at,classification,sentiment,'plivo'::text FROM public.plivo_calls
    WHERE company_id=${scope.companyId}::uuid AND user_id=${scope.actorId} AND campaign_id=${scope.campaignId}
    UNION ALL
    SELECT id,contact_id,status,duration,started_at,ended_at,classification,sentiment,'twilio-openai'::text FROM public.twilio_openai_calls
    WHERE company_id=${scope.companyId}::uuid AND user_id=${scope.actorId} AND campaign_id=${scope.campaignId}
    UNION ALL
    SELECT id,contact_id,status,duration_seconds,started_at,ended_at,classification,sentiment,COALESCE(engine,'sip') FROM public.sip_calls
    WHERE company_id=${scope.companyId}::uuid AND user_id=${scope.actorId} AND campaign_id=${scope.campaignId}
  )
  SELECT h.id,h.contact_id AS "contactId",
    CASE WHEN h.status IN ('pending','queued','initiated','ringing','answered','in-progress','in_progress',
      'completed','busy','failed','no-answer','no_answer','canceled','cancelled','credit_failed')
      THEN h.status ELSE 'unknown' END AS status,h.duration,
    to_char(h.started_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startedAt",
    to_char(h.ended_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endedAt",
    -- Provider and model text is untrusted even in summary fields. Only exact
    -- application-defined categories leave storage; no freeform fallback.
    CASE WHEN h.classification IN ('hot','warm','neutral','cold','lost') THEN h.classification ELSE NULL END AS classification,
    CASE WHEN h.sentiment IN ('positive','neutral','negative') THEN h.sentiment ELSE NULL END AS sentiment,
    CASE WHEN h.engine IN ('elevenlabs','plivo','twilio-openai','elevenlabs-sip','openai-sip','sip')
      THEN h.engine ELSE 'unknown' END AS engine,
    CASE WHEN ${includeContactFields} THEN left(concat_ws(' ',c.first_name,c.last_name),512) END AS name,
    CASE WHEN ${includeContactFields} THEN left(c.phone,128) END AS phone,
    CASE WHEN ${includeContactFields} THEN left(c.email,320) END AS email
  FROM history h LEFT JOIN public.contacts c ON c.id=h.contact_id
    AND c.company_id=${scope.companyId}::uuid AND c.campaign_id=${scope.campaignId}
  WHERE h.contact_id IS NULL OR c.id IS NOT NULL
  ORDER BY h.started_at DESC NULLS LAST,engine,h.id LIMIT ${MAX_CAMPAIGN_HISTORY_ROWS+1}`);
  if(result.rows.length>MAX_CAMPAIGN_HISTORY_ROWS)
    throw new CampaignContactRefusal(413,"Campaign history exceeds the safe read limit; no partial history was returned.");
  return result.rows;
}
export async function readCampaignHistoryInTransaction(tx:Tx,scope:NativeCampaignContactScope):Promise<ScopedCampaignHistoryRow[]> {
  const rows=await historyRows(tx,scope,false);
  // Browser campaign dashboard needs call status, identity and aggregate
  // evidence only. Do not expose transcripts, recordings, AI summaries or PII.
  return rows.map(({name:_name,phone:_phone,email:_email,...row})=>row);
}
// Force every nonempty user-controlled text cell to spreadsheet text, not
// formula syntax. Normalise controls, quote every cell and double quotes so
// embedded commas/quotes/newlines cannot produce another cell or row.
export function campaignCsvText(value:string|null|undefined):string {
  if(!value)return '""';
  const clean=Array.from(value).map(ch=>ch.charCodeAt(0)<32||ch.charCodeAt(0)===127?" ":ch).join("");
  return `"'${clean.replace(/"/g,'""')}"`;
}
function csvDate(value:string|null):string {
  const parsed=typeof value==="string"?new Date(value):null;
  return campaignCsvText(parsed&&Number.isFinite(parsed.getTime())?parsed.toISOString():null);
}
function csvDuration(value:number|null):string {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?`"${value}"`:'""';
}
export async function exportCampaignHistoryInTransaction(tx:Tx,scope:NativeCampaignContactScope):Promise<string> {
  const rows=await historyRows(tx,scope,true);
  const header='"Contact Name","Phone Number","Email","Call Status","Lead Classification","Sentiment","Duration (seconds)","Call Started","Call Ended","Engine"';
  return [header,...rows.map(row=>[
    campaignCsvText(row.name),campaignCsvText(row.phone),campaignCsvText(row.email),campaignCsvText(row.status),
    campaignCsvText(row.classification),campaignCsvText(row.sentiment),csvDuration(row.duration),csvDate(row.startedAt),csvDate(row.endedAt),campaignCsvText(row.engine),
  ].join(","))].join("\r\n");
}
