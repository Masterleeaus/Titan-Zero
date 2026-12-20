import {buildRoleWorkerSeparationProjection} from './source/roles/role-worker-separation.mjs';
import {validateRoleWorkerIntegrity} from './source/roles/role-worker-integrity.mjs';
import {buildRoleWorkerStaffingProjection} from './source/roles/role-worker-staffing-projection.mjs';

// Canonical catalogue and roster records supplied by trusted native caller only.
// This adapter is advisory; it does not confer authority or prove dispatch readiness.
const id=v=>typeof v==='string'&&v.length>0&&v.length<=180&&v===v.trim()&&/^[A-Za-z0-9._:-]+$/.test(v);
const activeStates=new Set(['active','paused','retired']);
export function projectNativeRoleCoverage(companyId,roles,roster,criticalRoleIds=[]){
 if(!id(companyId)||companyId.length>128||!Array.isArray(roles)||!Array.isArray(roster)||!Array.isArray(criticalRoleIds))throw TypeError('Invalid native role coverage input');
 const roleIds=new Set(),agentIds=new Set();
 const roleDefinitions=roles.map(role=>{
  if(!role||!id(role.id)||roleIds.has(role.id))throw TypeError('Invalid or duplicate native role');
  roleIds.add(role.id);
  return {role_definition_id:role.id,name:role.id,company_boundary:'company_id',activation_confers_authority:false};
 });
 if(new Set(criticalRoleIds).size!==criticalRoleIds.length||criticalRoleIds.some(role=>!roleIds.has(role)))throw TypeError('Invalid critical native role');
 const active=[];
 for(const agent of roster){
  if(!agent||agent.companyId!==companyId||!id(agent.agentId)||agentIds.has(agent.agentId)||!roleIds.has(agent.roleId)||!activeStates.has(agent.status))throw TypeError('Invalid native roster identity');
  agentIds.add(agent.agentId);
  if(agent.status==='active')active.push({company_id:companyId,worker_id:agent.agentId,role_definition_id:agent.roleId,status:'active'});
 }
 const input={critical_role_definition_ids:criticalRoleIds};
 const separation=buildRoleWorkerSeparationProjection({company_id:companyId,role_definitions:roleDefinitions,roster:active,assignments:[]});
 const integrity=validateRoleWorkerIntegrity(separation,input);
 const staffing=buildRoleWorkerStaffingProjection(separation,integrity,input);
 if([separation,integrity,staffing].some(p=>p.company_id!==companyId||p.grants_authority!==false||p.automatic_execution!==false||p.read_only!==true))throw Error('Invalid donor staffing projection');
 return {companyId,advisoryOnly:true,grantsAuthority:false,executionPermitted:false,assignmentCoverageEvaluated:false,
  totalRosterInstances:roster.length,activeRosterInstances:active.length,roleCoverage:staffing.roles.map(r=>({roleId:r.role_definition_id,activeCount:r.staffed_worker_count,critical:r.critical})),
  criticalUnstaffed:staffing.summary.critical_unstaffed_roles};
}
