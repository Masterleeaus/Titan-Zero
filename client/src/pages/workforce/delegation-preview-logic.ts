export const blockerLabels:Record<string,string> = {
  coordinator_missing:"No team coordinator",coordinator_inactive:"Coordinator inactive",coordinator_ambiguous:"Multiple active coordinators",
  specialist_missing:"No duty specialist",specialist_inactive:"Specialist inactive",specialist_ambiguous:"Multiple active specialists",
  specialist_permissions_unknown:"Specialist permissions unavailable",specialist_permissions_missing:"Required specialist permissions missing",
};
function previewObject(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid delegation preview.");
  return v as Record<string,unknown>;
}
const previewId=(v:unknown):v is string=>typeof v==="string"&&v.trim()!==""&&v.length<=255;
export function parseDelegationPreview(value:unknown,companyId:string){
  const p=previewObject(value);
  if(p.companyId!==companyId||p.advisoryOnly!==true||p.grantsAuthority!==false||p.executionPermitted!==false||
     !Array.isArray(p.duties)||p.duties.length>100)throw Error("Invalid delegation preview.");
  const seen=new Set<string>();
  return p.duties.map(value=>{
    const d=previewObject(value);
    if(!previewId(d.teamId)||!previewId(d.dutyId)||!previewId(d.coordinatorRoleId)||!previewId(d.specialistRoleId)||
       !(d.coordinatorAgentId===null||previewId(d.coordinatorAgentId))||!(d.specialistAgentId===null||previewId(d.specialistAgentId))||
       !Array.isArray(d.blockers)||!d.blockers.every(x=>typeof x==="string"&&Object.hasOwn(blockerLabels,x))||
       !(d.missingToolCount===null||(typeof d.missingToolCount==="number"&&Number.isSafeInteger(d.missingToolCount)&&d.missingToolCount>=0))||
       typeof d.staffingCandidate!=="boolean"||d.staffingCandidate!==(d.blockers.length===0)||
       (d.staffingCandidate&&(!d.coordinatorAgentId||!d.specialistAgentId||d.missingToolCount!==0)))throw Error("Invalid delegation duty.");
    // Explicitly narrow values from the untrusted record before exposing them to JSX.
    const coordinatorAgentId=previewId(d.coordinatorAgentId)?d.coordinatorAgentId:null;
    const specialistAgentId=previewId(d.specialistAgentId)?d.specialistAgentId:null;
    const missingToolCount=typeof d.missingToolCount==="number"?d.missingToolCount:null;
    const key=d.teamId+":"+d.dutyId;
    if(seen.has(key))throw Error("Duplicate delegation duty.");seen.add(key);
    return {key,teamId:d.teamId,dutyId:d.dutyId,coordinatorRoleId:d.coordinatorRoleId,specialistRoleId:d.specialistRoleId,
      coordinatorAgentId,specialistAgentId,missingToolCount,
      blockers:d.blockers as string[],staffingCandidate:d.staffingCandidate};
  });
}
