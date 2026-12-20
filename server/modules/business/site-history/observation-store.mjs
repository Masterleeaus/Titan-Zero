import {ids,text,enumValue,conditions,paging} from './validation.mjs';
import {property,linkedVisit,scoped,page,conflict,audit} from './scope.mjs';
const cols='id,company_id AS "companyId",property_id AS "propertyId",kind,area,condition,body,pinned,visit_id AS "visitId",actor_id AS "actorId",created_at AS "createdAt"';
export function observationInput(input){const kind=enumValue(input.kind,['note','condition']);const body=text(input.body,4000),visitId=input.visitId??null;if(visitId!==null)ids(visitId);if(kind==='note'){if(input.area!=null||input.condition!=null||typeof input.pinned!=='boolean')throw TypeError('Invalid note');return {kind,body,visitId,area:null,condition:null,pinned:input.pinned};}if(input.pinned!==false)throw TypeError('Invalid condition');return {kind,body,visitId,area:text(input.area,200),condition:enumValue(input.condition,conditions),pinned:false};}
export async function addObservation(c,co,pid,actor,input){
 ids(co,pid,input.id);if(!await property(c,co,pid,true))return null;const v=observationInput(input);text(actor,255);
 if(v.visitId&&!await linkedVisit(c,co,pid,v.visitId))conflict();
 const row=scoped((await c.query('INSERT INTO public.property_site_observations(id,company_id,property_id,kind,area,condition,body,pinned,visit_id,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING RETURNING '+cols,[input.id,co,pid,v.kind,v.area,v.condition,v.body,v.pinned,v.visitId,actor])).rows,co,pid,1)[0];
 if(row){await audit(c,co,actor,'site.observation.record',row.id);return row;}
 const prior=scoped((await c.query('SELECT '+cols+' FROM public.property_site_observations WHERE company_id=$1 AND property_id=$2 AND id=$3',[co,pid,input.id])).rows,co,pid,1)[0];if(!prior||prior.actorId!==actor||Object.entries(v).some(([k,x])=>prior[k]!==x))conflict();return prior;
}
export async function listObservations(c,co,pid,input={}){if(!await property(c,co,pid))return null;const {limit,offset}=paging(input),kind=enumValue(input.kind,['note','condition']);const rows=(await c.query('SELECT '+cols+' FROM public.property_site_observations WHERE company_id=$1 AND property_id=$2 AND kind=$3 ORDER BY pinned DESC,created_at DESC,id LIMIT $4 OFFSET $5',[co,pid,kind,limit+1,offset])).rows;return page(rows,co,pid,input);}
