/**
 * #958/#489: staffing-only delegation preview. Adapted from native Field Service
 * Workforce e74cfa4523de1fc33fa7c7b867cc90accecc2923:
 * packages/workforce/hierarchy/delegation-routing-runtime.mjs and
 * packages/workforce/decision/decision-rights-runtime.mjs.
 * Native team definitions, planned duties and the company roster are canonical.
 * No invented hierarchy edges, permission grants, handoffs or dispatch.
 */
import { MVP_TEAM_DUTIES } from '../capabilities/mvp-teams.ts';
import { FUNCTIONAL_TEAMS } from '../capabilities/teams/index.ts';
type Candidate = { companyId: string; agentId: string; roleId: string; teamId: string|null; status: string; permissions?: readonly string[] };
const textId=(v:unknown):v is string=>typeof v==='string'&&v.trim()!==''&&v.length<=255;
const states=['active','paused','retired'];
function select(rows:readonly Candidate[], teamId:string, roleId:string) {
  const matches=rows.filter(r=>r.teamId===teamId&&r.roleId===roleId);
  const active=matches.filter(r=>r.status==='active');
  if(active.length>1)return {state:'ambiguous' as const,agent:null};
  if(active.length===1)return {state:'candidate' as const,agent:active[0]};
  return {state:matches.length?'inactive' as const:'missing' as const,agent:null};
}
export function projectMvpDelegationPreview(companyId:string, rows:unknown) {
  if(!textId(companyId)||!Array.isArray(rows))throw Error('Invalid delegation roster');
  const seen=new Set<string>();
  const candidates:Candidate[]=[];
  for(const value of rows){
    const row=value as Candidate;
    if(!row||row.companyId!==companyId||!textId(row.agentId)||!textId(row.roleId)||
       !(row.teamId===null||textId(row.teamId))||!states.includes(row.status)||seen.has(row.agentId)||
       (row.permissions!==undefined&&(!Array.isArray(row.permissions)||!row.permissions.every(textId))))
      throw Error('Invalid delegation roster');
    seen.add(row.agentId);candidates.push(row);
  }
  const duties=MVP_TEAM_DUTIES.map(duty=>{
    const team=FUNCTIONAL_TEAMS.find(t=>t.id===duty.team);
    if(!team)throw Error('MVP team missing');
    const coordinator=select(candidates,team.id,team.coordinator);
    const specialist=select(candidates,team.id,duty.roleId);
    const blockers:string[]=[];
    if(coordinator.state!=='candidate')blockers.push('coordinator_'+coordinator.state);
    if(specialist.state!=='candidate')blockers.push('specialist_'+specialist.state);
    let missingToolCount:number|null=null;
    if(specialist.agent){
      if(!specialist.agent.permissions)blockers.push('specialist_permissions_unknown');
      else{
        missingToolCount=duty.tools.filter(tool=>!specialist.agent?.permissions?.includes(tool)).length;
        if(missingToolCount>0)blockers.push('specialist_permissions_missing');
      }
    }
    return {teamId:team.id,dutyId:duty.dutyId,coordinatorRoleId:team.coordinator,specialistRoleId:duty.roleId,
      coordinatorAgentId:coordinator.agent?.agentId??null,specialistAgentId:specialist.agent?.agentId??null,
      missingToolCount,blockers,staffingCandidate:blockers.length===0};
  });
  return {companyId,advisoryOnly:true,grantsAuthority:false,executionPermitted:false,duties} as const;
}
