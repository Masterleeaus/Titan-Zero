/**
 * Native company-controls read projection. Donor functions are reused only for
 * deterministic provenance and protected-action explanations. The canonical
 * store, owner rules and runtime policy evaluator remain authoritative.
 */
import {resolveSetting} from './source/settings-resolution.mjs';
import {projectApprovalPolicySettings,buildApprovalRequirementProjection,evaluateApprovalPolicyRequirement} from './source/approval-policy-settings.mjs';

export function projectNativeControlsExplanation(companyId,document,defaults,configured,ownerRules){
 if(typeof companyId!=='string'||!companyId.trim()||typeof configured!=='boolean'||!document||!defaults||
    !Array.isArray(ownerRules)||ownerRules.length===0||!ownerRules.every(v=>typeof v==='string'&&v.length>0))throw TypeError('Invalid native controls projection');
 const fields=['requireApprovalFor','deniedTools'];
 const settings=fields.map(key=>{
  const initial=defaults.policy[key];
  if(!Array.isArray(initial)||!initial.every(v=>typeof v==='string'))throw TypeError('Invalid native control defaults');
  return {key,scope:'company',type:'array',default:initial};
 });
 const registry={company_boundary:'company_id',settings};
 const values=Object.fromEntries(fields.map(key=>{
  const value=document.policy[key];
  if(!Array.isArray(value)||!value.every(v=>typeof v==='string'))throw TypeError('Invalid native controls policy');
  return [key,value];
 }));
 const layers=configured?{company:{company_id:companyId,values}}:{};
 const origins=Object.fromEntries(fields.map(key=>{
  const r=resolveSetting(key,{registry,context:{company_id:companyId},layers});
  if(r.company_id!==companyId||r.grants_authority!==false)throw Error('Invalid donor resolution');
  return [key,r.source_scope];
 }));
 const policy=projectApprovalPolicySettings({company_id:companyId,settings:{approvalPolicySettings:{protected_actions:'approval'}}});
 const protectedActions=ownerRules.map(capability=>{
  const projection=buildApprovalRequirementProjection({company_id:companyId,projected_settings:policy,capability,risk:'none',protected_action:true});
  const final=evaluateApprovalPolicyRequirement({company_id:companyId,projection,runtime_requirement:{company_id:companyId,requirement_level:'approval',authority_required:true}});
  if(final.execution_permitted!==false||final.approval_satisfied!==false||final.authority_granted!==false||final.requirement_level!=='approval')throw Error('Invalid donor approval projection');
  return {action:capability,requiresOwnerApproval:true,approvalSatisfied:false};
 });
 return {companyId,advisoryOnly:true,grantsAuthority:false,executionPermitted:false,origins,protectedActions};
}
