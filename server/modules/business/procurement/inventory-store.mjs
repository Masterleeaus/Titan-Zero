import {requireIds,page,cleanText,quantity,quantityText,stamp} from './validation.mjs';
import {one,conflict,resultPage} from './repository-common.mjs';
import {reorderPreview} from './stock-readiness.mjs';
const columns='id,company_id AS "companyId",name,sku,unit_label AS "unitLabel",store_section AS "storeSection",quantity::text,reorder_level::text AS "reorderLevel",updated_at::text AS revision';
const project=row=>({...row,reorder:reorderPreview(row)});
export async function listInventory(client,companyId,input={}){
 requireIds(companyId);const {search,limit,offset}=page(input);
 const result=await client.query('SELECT '+columns+' FROM public.inventory_items WHERE company_id=$1 AND (strpos(lower(name),lower($2))>0 OR strpos(lower(coalesce(sku,\'\')),lower($2))>0 OR strpos(lower(coalesce(store_section,\'\')),lower($2))>0) ORDER BY lower(name),id LIMIT $3 OFFSET $4',[companyId,search,limit+1,offset]);
 const out=resultPage(result.rows,companyId,input);return {...out,rows:out.rows.map(project)};
}
export async function createInventory(client,companyId,actorId,input){
 requireIds(companyId,input.id);
 const expected={name:cleanText(input.name,200),sku:cleanText(input.sku,100,true),unitLabel:cleanText(input.unitLabel,50),storeSection:cleanText(input.storeSection,100,true),quantity:quantityText(quantity(input.quantity)),reorderLevel:quantityText(quantity(input.reorderLevel))};
 const args=[companyId,actorId,input.id,expected.name,expected.sku,expected.unitLabel,expected.storeSection,expected.quantity,expected.reorderLevel];
 const added=await one(client,'SELECT '+columns+' FROM public.procurement_create_inventory($1,$2,$3,$4,$5,$6,$7,$8,$9)',args,companyId);
 if(!added)conflict();return project(added);
}
export async function recordStockCount(client,companyId,actorId,input){
 requireIds(companyId,input.id);const value=quantityText(quantity(input.quantity)),revision=stamp(input.revision);
 const row=await one(client,'SELECT '+columns+' FROM public.procurement_record_stock_count($1,$2,$3,$4,$5)',[companyId,actorId,input.id,value,revision],companyId);
 if(!row)conflict();return project(row);
}
