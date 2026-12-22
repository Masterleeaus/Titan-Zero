import {ids,integer,text} from './validation.mjs';
import {templateConfig} from './template-policy.mjs';
import {scoped,audit,conflict} from './scope.mjs';
const cols='id,company_id AS "companyId",template_id AS "templateId",version,actor_id AS "actorId",config,created_at AS "createdAt"';
const checked=(r,co)=>{const v=scoped(r,co);if(!v)return null;ids(v.templateId);integer(v.version,1,2147483647);return {...v,config:templateConfig(v.config)};};
export async function readTemplate(c,co,id){ids(co,id);return checked((await c.query('SELECT '+cols+' FROM public.job_intake_template_revisions WHERE company_id=$1 AND id=$2',[co,id])).rows[0],co);}
export async function latestTemplate(c,co,id){ids(co,id);return checked((await c.query('SELECT '+cols+' FROM public.job_intake_template_revisions WHERE company_id=$1 AND template_id=$2 ORDER BY version DESC LIMIT 1',[co,id])).rows[0],co);}
export async function listTemplates(c,co,offset=0){ids(co);integer(offset,0,100000);const rows=(await c.query('SELECT * FROM (SELECT DISTINCT ON(template_id) '+cols+' FROM public.job_intake_template_revisions WHERE company_id=$1 ORDER BY template_id,version DESC) q ORDER BY "templateId" LIMIT 31 OFFSET $2',[co,offset])).rows;if(rows.length>31)throw Error('Template page limit');return {companyId:co,offset,limit:30,hasMore:rows.length>30,rows:rows.slice(0,30).map(r=>checked(r,co))};}
export async function publishTemplate(c,co,actor,input){
 ids(co,input.id,input.templateId);text(actor,255);const version=integer(input.expectedVersion,0,2147483646)+1,config=templateConfig(input.config);
 const replay=await readTemplate(c,co,input.id);if(replay){if(replay.templateId!==input.templateId||replay.version!==version||replay.actorId!==actor||JSON.stringify(replay.config)!==JSON.stringify(config))conflict();return replay;}
 const last=await latestTemplate(c,co,input.templateId);if((last?.version??0)!==version-1)conflict();
 const row=checked((await c.query('INSERT INTO public.job_intake_template_revisions(id,company_id,template_id,version,actor_id,config) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING RETURNING '+cols,[input.id,co,input.templateId,version,actor,JSON.stringify(config)])).rows[0],co);
 if(!row)conflict();await audit(c,co,actor,'template',row.id);return row;
}
