/** #931/#920/#966: owner-only, read-only progress, using actual persisted evidence.
 * Scope discovery is bounded and no stored effect is assumed to confer authority.
 * Only the canonical native internal Job Completion action is classified here.
 * Deterministic task completion alone does not establish AI trust credit.
 */
import {withTenant,type TenantPool,type TenantQueryClient} from '../../infrastructure/database/tenant-context.ts';
import {actionSpec} from '../../workforce/smart-tasks/actions.ts';
import {isTeamEmailAutonomyScope} from '../../workforce/runtime/team-autonomy-scope.ts';
import {hashAction} from './approval-signing.ts';
import {qualifySupervision,type AutonomyScope,type EffectKind} from './earned-autonomy.ts';
import {validTrustScope,validTrustId} from './earned-autonomy-intake.ts';
import {readAutonomyReviewSnapshot,type AutonomyReviewSnapshot} from './earned-autonomy-evidence-pg.ts';
import {buildAutonomyAssuranceReview} from './earned-autonomy-assurance.ts';
import type {AutonomyProgressRow,AutonomyProgressView} from '../../../shared/earned-autonomy-dashboard.ts';
export type DashboardResult={kind:'forbidden'}|{kind:'ok';view:AutonomyProgressView};
export interface AutonomyDashboardReader {read(companyId:string,actorId:string):Promise<DashboardResult>}
const MAX_SCOPES=20;
const view=(companyId:string,state:AutonomyProgressView['state'],rows:AutonomyProgressRow[]=[],truncated=false):AutonomyProgressView=>
 ({companyId,state,rows,truncated,requiredOutputs:20,requiredDays:30,authorityGranted:false});
function knownEffect(scope:AutonomyScope):EffectKind {
 if(scope.domain==='jobs'&&scope.action==='jobs.completion_review'&&actionSpec(scope.action)?.risk==='write')return 'non_transfer';
 // #489: an Agent Team customer email moves no money (team-autonomy-scope.ts).
 if(isTeamEmailAutonomyScope(scope))return 'non_transfer';
 return 'unknown';
}
export function projectAutonomyProgress(scope:AutonomyScope,snapshot:AutonomyReviewSnapshot,now:Date):AutonomyProgressRow{
 const effect=knownEffect(scope);
 const q=qualifySupervision(scope,effect,snapshot.evidence,snapshot.epoch,now);
 const active=!!snapshot.epoch&&snapshot.epoch.status==='active';
 const assurance=buildAutonomyAssuranceReview(scope,active?snapshot.epoch:null,snapshot.evidence,q,now);
 const status=effect==='unknown'?'unclassified':!active?'not_active':q.qualifiedForOwnerReview?'qualified_for_review':'supervised';
 return {id:hashAction('autonomy.scope',scope),domain:scope.domain,action:scope.action,risk:scope.risk,policyRevision:scope.policyRevision,
  status,observedDays:effect==='unknown'||!active?0:q.observedDays,verifiedOutputs:effect==='unknown'||!active?0:q.correctOutputs,
  historicalOutputs:snapshot.evidence.length,contradictedOutputs:assurance.contradictedOutputs,calibration:'not_assessed'};
}
async function owner(db:TenantQueryClient,companyId:string,actorId:string){
 const rows=(await db.query<{role:string|null}>('SELECT public.business_actor_role($1,$2) AS role',[companyId,actorId])).rows;
 return rows.length===1&&rows[0].role==='owner';
}
export function createAutonomyDashboardReader(pool:TenantPool,now:()=>Date=()=>new Date()):AutonomyDashboardReader {
 return {async read(companyId,actorId){
  if(!validTrustId(actorId))return {kind:'forbidden'};
  return withTenant(pool,companyId,async db=>{
   if(!await owner(db,companyId,actorId))return {kind:'forbidden'};
   // Draft migration is deliberately unregistered. Missing schema is an explicit
   // unavailable state, never an invented zero count or a false "ready".
   const schema=(await db.query<{available:boolean}>(`SELECT
    to_regclass('public.autonomy_supervision_epochs') IS NOT NULL
    AND to_regclass('public.autonomy_output_evidence') IS NOT NULL
    AND to_regclass('public.autonomy_output_verifications') IS NOT NULL AS available`)).rows;
   if(schema.length!==1||schema[0].available!==true)return await owner(db,companyId,actorId)?{kind:'ok',view:view(companyId,'unavailable')}:{kind:'forbidden'};
   const scopes=(await db.query<{domain:string;action:string;risk:string;policy_revision:string}>(`
    SELECT domain,action,risk,policy_revision FROM (
     SELECT domain,action,risk,policy_revision FROM public.autonomy_supervision_epochs WHERE company_id=$1::uuid
     UNION SELECT domain,action,risk,policy_revision FROM public.autonomy_output_evidence WHERE company_id=$1::uuid
    ) scopes ORDER BY domain,action,risk,policy_revision LIMIT 21`,[companyId])).rows;
   const rows:AutonomyProgressRow[]=[];
   for(const s of scopes.slice(0,MAX_SCOPES)){
    const scope={companyId,domain:s.domain,action:s.action,risk:s.risk,policyRevision:s.policy_revision};
    if(!validTrustScope(scope))throw Error('Invalid stored autonomy scope');
    const snapshot=await readAutonomyReviewSnapshot(db,scope);
    rows.push(projectAutonomyProgress(scope,snapshot,now()));
   }
   if(!await owner(db,companyId,actorId))return {kind:'forbidden'};
   return {kind:'ok',view:view(companyId,'available',rows,scopes.length>MAX_SCOPES)};
  },{appRole:'desk_app'});
 }};
}
