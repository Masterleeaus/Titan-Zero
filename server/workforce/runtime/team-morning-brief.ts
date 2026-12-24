/** One explicitly owner-activated deterministic Team duty. A durable local-day
 * attempt is never replayed after uncertain dispatch. No provider or sends. */
import {withTenant,type TenantPool,type TenantQueryClient,isCompanyId} from '../../infrastructure/database/tenant-context.ts';
import {decodeCommercialGrant,usableCommercialGrant,type CommercialGrant} from './commercial-entitlement.ts';
import {sameCommercialGrant} from './commercial-provider-policy.ts';
import {hasMandatoryMonthlyAud,readCompanyAiBudget} from './company-ai-budget.ts';
import {isKnownTimeZone} from './local-schedule.ts';
import {dutyAgent} from '../capabilities/mvp-duty-runs.ts';
import type {RosterAgent} from '../roster.ts';
import type {WorkforceRuntime} from './compose.ts';
import type {JobSpec} from './scheduler.ts';
import {createOverdueCompanyPage} from '../smart-tasks/overdue-sweep.ts';
import type {SqlExecutor} from './pg-store.ts';
export const TEAM_MORNING_BRIEF_JOB='team-morning-brief-sweep';
const DUTY='morning-schedule-brief' as const;
export type BriefSetting={enabled:boolean;timezone:string;revision:number;actorId:string};
const actorOk=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/.test(x);
function fail(code:string){return Object.assign(Error('Team schedule unavailable'),{code});}
function readSetting(row:Record<string,unknown>|undefined):BriefSetting|null{
 if(!row)return null;
 if(typeof row.enabled!=='boolean'||!isKnownTimeZone(row.timezone)||typeof row.revision!=='number'||!Number.isSafeInteger(row.revision)||row.revision<1||!actorOk(row.actor_id))throw Error('Invalid Team schedule');
 return {enabled:row.enabled,timezone:row.timezone,revision:row.revision,actorId:row.actor_id};
}
async function owner(db:TenantQueryClient,company:string,actor:string){
 if(!actorOk(actor))return false;
 const r=await db.query<{role:unknown}>('SELECT public.business_actor_role($1::uuid,$2) AS role',[company,actor]);return r.rows.length===1&&r.rows[0].role==='owner';
}
async function entitlement(db:TenantQueryClient,company:string):Promise<CommercialGrant|null>{
 const {rows}=await db.query<Record<string,unknown>>('SELECT * FROM public.company_ai_commercial_grants($1::uuid)',[company]);
 const g=decodeCommercialGrant(company,rows);
 // Any usable Agent Teams plan, bought in the app or the plugin (one plan covers both).
 return usableCommercialGrant(g)&&g.tier==='agent_team'&&hasMandatoryMonthlyAud(await readCompanyAiBudget(db,company))?g:null;
}
export function morningSlot(timezone:string,now:Date):string|null{
 if(!isKnownTimeZone(timezone)||!Number.isFinite(now.getTime()))return null;
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const part=(key:string)=>parts.find(p=>p.type===key)?.value;
 // Bounded catch-up during the local morning only; never replay yesterday.
 return ['09','10'].includes(part('hour')??'')?`${part('year')}-${part('month')}-${part('day')}`:null;
}
/** True only while `now` is still inside the morning window of the claimed local day. A claim taken just before the
 * window closes must not dispatch after it (#489): every pre-dispatch check calls this with a fresh clock reading. */
export function claimStillInWindow(timezone:string,day:string,now:Date):boolean{
 return typeof day==='string'&&morningSlot(timezone,now)===day;
}
export function createTeamMorningBriefStore(pool:TenantPool){
 const tenant=<T>(co:string,work:(db:TenantQueryClient)=>Promise<T>)=>withTenant(pool,co,work,{appRole:'desk_app'});
 const select=async(db:TenantQueryClient,co:string,lock=false)=>readSetting((await db.query<Record<string,unknown>>(`SELECT enabled,timezone,revision,actor_id FROM public.workforce_team_morning_brief_settings WHERE company_id=$1::uuid${lock?' FOR UPDATE':''}`,[co])).rows[0]);
 return {
  read:(co:string,actor:string)=>tenant(co,async db=>{if(!await owner(db,co,actor))throw fail('42501');return select(db,co);}),
  set:(co:string,actor:string,input:{enabled:boolean;timezone:string;expectedRevision:number|null})=>tenant(co,async db=>{
   if(!input||typeof input.enabled!=='boolean'||!isKnownTimeZone(input.timezone)||(input.expectedRevision!==null&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1||input.expectedRevision>=2147483647)))throw fail('22023');
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[co]);
   // business_actor_role takes FOR SHARE on membership/users. Never hold it
   // while waiting for the canonical commercial lock.
   if(!await owner(db,co,actor))throw fail('42501');
   const previous=await select(db,co,true);
   if((previous?.revision??null)!==input.expectedRevision)throw fail('40001');
   if(input.enabled&&!await entitlement(db,co))throw fail('42501');
   const revision=(previous?.revision??0)+1;
   const result=await db.query<Record<string,unknown>>(`INSERT INTO public.workforce_team_morning_brief_settings(company_id,enabled,timezone,revision,actor_id) VALUES($1::uuid,$2,$3,$4,$5)
    ON CONFLICT(company_id) DO UPDATE SET enabled=EXCLUDED.enabled,timezone=EXCLUDED.timezone,revision=EXCLUDED.revision,actor_id=EXCLUDED.actor_id,updated_at=now() RETURNING enabled,timezone,revision,actor_id`,[co,input.enabled,input.timezone,revision,actor]);
   const saved=readSetting(result.rows[0]);if(!saved)throw Error('Team setting receipt unavailable');
   await db.query(`INSERT INTO public.audit_logs(company_id,user_id,action,resource_type,resource_id,metadata,severity) VALUES($1::uuid,$2,'team.morning_brief.set','team_schedule',$1,$3::jsonb,'info')`,[co,actor,JSON.stringify({enabled:saved.enabled,timezone:saved.timezone,revision})]);return saved;
  }),
  async claim(co:string,now:Date){return tenant(co,async db=>{
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[co]);
   const s=await select(db,co,true);if(!s?.enabled||!await owner(db,co,s.actorId))return null;
   const grant=await entitlement(db,co),day=morningSlot(s.timezone,now);if(!grant||!day)return null;
   const r=await db.query(`INSERT INTO public.workforce_team_morning_brief_slots(company_id,local_day,revision) VALUES($1::uuid,$2::date,$3) ON CONFLICT DO NOTHING RETURNING 1`,[co,day,s.revision]);
   return r.rows.length===1?{setting:s,grant,day}:null;
  });},
  async authorized(co:string,expected:BriefSetting,grant:CommercialGrant){return tenant(co,async db=>{
   // Lock before reading current setting/owner, not only inside entitlement:
   // a pause or revision change while waiting must be visible to this check.
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[co]);
   const s=await select(db,co);if(!s?.enabled||s.revision!==expected.revision||s.actorId!==expected.actorId||s.timezone!==expected.timezone)return false;
   const current=await entitlement(db,co);return !!current&&sameCommercialGrant(current,grant)&&await owner(db,co,s.actorId);
  });},
  async finish(co:string,day:string,revision:number,runId:string|null){return tenant(co,async db=>{await db.query(`UPDATE public.workforce_team_morning_brief_slots SET state=$4,run_id=$5 WHERE company_id=$1::uuid AND local_day=$2::date AND revision=$3 AND state='claimed'`,[co,day,revision,runId?'completed':'failed',runId]);});},
 };
}
export function scheduleTeamMorningBrief(opts:{pool:TenantPool;companyDb:SqlExecutor;runtime:Pick<WorkforceRuntime,'runTeamDuty'>;listAgents:(co:string)=>Promise<readonly RosterAgent[]>;schedule:(spec:JobSpec)=>void;now:()=>Date;enabled:()=>boolean}){
 const store=createTeamMorningBriefStore(opts.pool),page=createOverdueCompanyPage(opts.companyDb);let cursor:string|null=null,busy=false;
 const active=()=>{try{return opts.enabled()===true;}catch{return false;}};
 async function tickCompany(co:string){
  if(!active()||!isCompanyId(co))return;
  const c=await store.claim(co,opts.now());if(!c)return;
  let resultId:string|null=null;
  try{
   const permitted=async()=>active()&&await store.authorized(co,c.setting,c.grant)&&active();
   // Dispatch only inside the claimed day's window, rechecked with a fresh clock on every call (#489).
   const authorize=async()=>claimStillInWindow(c.setting.timezone,c.day,opts.now())&&await permitted()&&claimStillInWindow(c.setting.timezone,c.day,opts.now());
   const result=await opts.runtime.runTeamDuty(co,DUTY,{date:c.day},authorize,async()=>dutyAgent(co,await opts.listAgents(co),DUTY));
   // A brief that finished is still recorded if the window closed while it ran; rollout, owner and plan must still hold.
   if(result?.status==='completed'&&await permitted())resultId=result.run.id;
  }finally{await store.finish(co,c.day,c.setting.revision,resultId);}
 }
 async function tick(){if(busy||!active())return;busy=true;try{const ids=await page(cursor,64);for(const co of ids){if(!active())break;try{await tickCompany(co);}catch{/* One tenant cannot interrupt others. */}cursor=co;}if(ids.length<64)cursor=null;}finally{busy=false;}}
 opts.schedule({id:TEAM_MORNING_BRIEF_JOB,companyId:'workforce-system',agentId:'team-morning-brief',kind:'recurring',workKind:'scheduled',runAt:opts.now().getTime(),intervalMs:60_000,work:tick});return {tick,tickCompany};
}
