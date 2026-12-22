import {requireIds,page,cleanText,quantity,quantityText,stamp,materialStatuses} from './validation.mjs';
import {one,conflict,resultPage} from './repository-common.mjs';
import {materialAvailability} from './stock-readiness.mjs';
const columns='id,company_id AS "companyId",work_order_id AS "jobId",name,quantity::text,unit_label AS "unitLabel",store_section AS "storeSection",status,source,sku,sort_order AS "sortOrder",updated_at::text AS revision';
const stockColumns='id,company_id AS "companyId",name,sku,unit_label AS "unitLabel",quantity::text';
async function job(client,companyId,jobId){
 return one(client,'SELECT id,company_id AS "companyId",status,title FROM public.work_orders WHERE company_id=$1 AND id=$2',[companyId,jobId],companyId);
}
export async function listMaterialJobs(client,companyId,input={}){
 requireIds(companyId);const {search,limit,offset}=page(input);
 return resultPage((await client.query('SELECT id,company_id AS "companyId",title,status FROM public.work_orders WHERE company_id=$1 AND strpos(lower(title),lower($2))>0 ORDER BY lower(title),id LIMIT $3 OFFSET $4',[companyId,search,limit+1,offset])).rows,companyId,input);
}
export async function listJobMaterials(client,companyId,jobId,input={}){
 const parent=await job(client,companyId,jobId);if(!parent)return null;
 const {search,limit,offset}=page(input);
 const result=await client.query('SELECT '+columns+' FROM public.job_material_lines WHERE company_id=$1 AND work_order_id=$2 AND strpos(lower(name),lower($3))>0 ORDER BY sort_order,id LIMIT $4 OFFSET $5',[companyId,jobId,search,limit+1,offset]);
 const out=resultPage(result.rows,companyId,input);
 // A bounded matching query per displayed line, never a reservation or stock allocation.
 const rows=[];
 for(const line of out.rows){
  if(line.jobId!==jobId||!materialStatuses.includes(line.status))throw Error('Invalid job material');
  const stock=(await client.query(`SELECT ${stockColumns}, (
   SELECT COALESCE(SUM(d.quantity),0)::text FROM public.job_material_lines d
   WHERE d.company_id=$1 AND d.work_order_id=$5 AND d.status<>'not_needed'
     AND lower(btrim(d.unit_label))=lower(btrim(inv.unit_label))
     AND CASE WHEN nullif(btrim(d.sku),'') IS NOT NULL
       THEN lower(btrim(d.sku))=lower(btrim(inv.sku))
       ELSE lower(btrim(d.name))=lower(btrim(inv.name)) END
  ) AS demand FROM public.inventory_items inv
  WHERE company_id=$1 AND lower(btrim(unit_label))=lower(btrim($2))
    AND CASE WHEN nullif(btrim($3::text),'') IS NOT NULL
      THEN lower(btrim(sku))=lower(btrim($3)) ELSE lower(btrim(name))=lower(btrim($4)) END
  ORDER BY id LIMIT 2`,[companyId,line.unitLabel,line.sku,line.name,jobId])).rows;
  rows.push({...line,availability:materialAvailability(line,stock,{aggregateJobDemand:true})});
 }
 return {...out,jobId,jobStatus:parent.status,rows};
}
export async function addJobMaterial(client,companyId,actorId,input){
 requireIds(companyId,input.jobId,input.id);
 const args=[companyId,actorId,input.jobId,input.id,cleanText(input.name,200),quantityText(quantity(input.quantity,true)),
  cleanText(input.unitLabel,50),cleanText(input.storeSection,100,true),cleanText(input.sku,100,true)];
 const result=await one(client,`SELECT data->>'id' AS id,data->>'companyId' AS "companyId",data
  FROM public.procurement_add_material($1,$2,$3,$4,$5,$6,$7,$8,$9) AS out(data)`,args,companyId);
 if(!result)return null;
 if(result.id!==input.id||result.data?.id!==input.id||result.data?.companyId!==companyId||result.data?.jobId!==input.jobId)conflict();
 return result.data;
}
export async function recordJobMaterialStatus(client,companyId,actorId,input){
 requireIds(companyId,input.jobId,input.id);
 if(!materialStatuses.includes(input.status))throw TypeError('Invalid material status');
 return one(client,'SELECT '+columns+' FROM public.procurement_record_material_status($1,$2,$3,$4,$5,$6)',[companyId,actorId,input.jobId,input.id,input.status,stamp(input.revision)],companyId);
}
