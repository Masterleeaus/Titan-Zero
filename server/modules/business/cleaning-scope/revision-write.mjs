import {ids,integer,text} from './validation.mjs';
import {validateTemplate} from './template-policy.mjs';
import {columns,checkedRow,latestRevision} from './revision-read.mjs';
import {BusinessHttpError} from '../business-http.mjs';
const conflict=()=>{throw new BusinessHttpError(409,'Scope revision changed or conflicts');};
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function publishRevision(c,co,serviceId,actor,input){
 ids(co,serviceId,input.id,input.templateId);text(actor,255);
 const expected=integer(input.expectedVersion,0,2147483646),serviceVersion=integer(input.serviceVersion,1,2147483647),config=validateTemplate(input.config);
 // Lock canonical service first; serializes template publication and rate edits.
 const service=(await c.query('SELECT id,company_id AS "companyId",version FROM public.business_services WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,serviceId])).rows[0];
 if(!service)return null;if(service.companyId!==co||service.id!==serviceId)throw Error('Service scope mismatch');
 const replay=checkedRow((await c.query('SELECT '+columns+' FROM public.cleaning_scope_revisions WHERE company_id=$1 AND service_id=$2 AND id=$3',[co,serviceId,input.id])).rows[0],co,serviceId);
 if(replay){if(replay.templateId!==input.templateId||replay.version!==expected+1||replay.serviceVersion!==serviceVersion||replay.actorId!==actor||!equal(replay.config,config))conflict();return replay;}
 if(service.version!==serviceVersion)conflict();
 const last=await latestRevision(c,co,serviceId,input.templateId);if((last?.version??0)!==expected)conflict();
 const row=checkedRow((await c.query('INSERT INTO public.cleaning_scope_revisions(id,company_id,service_id,template_id,version,service_version,actor_id,config) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT DO NOTHING RETURNING '+columns,[input.id,co,serviceId,input.templateId,expected+1,serviceVersion,actor,JSON.stringify(config)])).rows[0],co,serviceId,input.templateId);
 if(!row)conflict();await c.query('SELECT public.business_append_cleaning_scope_audit($1,$2,$3)',[co,actor,row.id]);return row;
}
