import {requireIds,page,cleanText,quantity,quantityText,stamp,materialStatuses} from './validation.mjs';
import {one,audit,conflict,resultPage,same} from './repository-common.mjs';
import {materialAvailability} from './stock-readiness.mjs';
const columns='id,company_id AS "companyId",work_order_id AS "jobId",name,quantity::text,unit_label AS "unitLabel",store_section AS "storeSection",status,source,sku,sort_order AS "sortOrder",updated_at::text AS revision';
const stockColumns='id,company_id AS "companyId",name,sku,unit_label AS "unitLabel",quantity::text';
async function job(client,companyId,jobId,lock=false){
 requireIds(companyId,jobId);
 return one(client,'SELECT id,company_id AS "companyId",status,title FROM public.work_orders WHERE company_id=$1 AND id=$2'+(lock?' FOR UPDATE':''),[companyId,jobId],companyId);
}
async function editableJob(client,co,j){
 const row=await job(client,co,j,true);if(!row)return null;
 if(['completed','cancelled'].includes(row.status))conflict();return row;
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
 const parent=await job(client,companyId,input.jobId,true);if(!parent)return null;
 const intent={jobId:input.jobId,name:cleanText(input.name,200),quantity:quantityText(quantity(input.quantity,true)),unitLabel:cleanText(input.unitLabel,50),storeSection:cleanText(input.storeSection,100,true),sku:cleanText(input.sku,100,true)};
 const receipt=await one(client,'SELECT material_id AS id,company_id AS "companyId",intent,response FROM public.job_material_create_receipts WHERE company_id=$1 AND work_order_id=$2 AND material_id=$3',[companyId,input.jobId,input.id],companyId);
 if(receipt){
  if(!receipt.intent||!same(receipt.intent,intent)||!receipt.response||receipt.response.companyId!==companyId||receipt.response.id!==input.id||!same(receipt.response,{...intent,status:'needed',source:'manual'}))conflict();
  return receipt.response;
 }
 if(['completed','cancelled'].includes(parent.status))conflict();
 const args=[companyId,input.jobId,input.id,intent.name,intent.quantity,intent.unitLabel,intent.storeSection,intent.sku];
 const added=await one(client,"INSERT INTO public.job_material_lines(company_id,work_order_id,id,name,quantity,unit_label,store_section,sku,status,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'needed','manual') ON CONFLICT(id) DO NOTHING RETURNING "+columns,args,companyId);
 // An existing legacy row cannot establish the original accepted request.
 if(!added)conflict();
 await audit(client,companyId,actorId,'job_material.create',added.id);
 return added;
}
export async function recordJobMaterialStatus(client,companyId,actorId,input){
 requireIds(companyId,input.jobId,input.id);if(!await editableJob(client,companyId,input.jobId))return null;
 if(!materialStatuses.includes(input.status))throw TypeError('Invalid material status');
 const row=await one(client,'UPDATE public.job_material_lines SET status=$4,updated_at=clock_timestamp() WHERE company_id=$1 AND work_order_id=$2 AND id=$3 AND updated_at=$5::timestamptz RETURNING '+columns,[companyId,input.jobId,input.id,input.status,stamp(input.revision)],companyId);
 if(!row)conflict();await audit(client,companyId,actorId,'job_material.status',row.id);return row;
}
