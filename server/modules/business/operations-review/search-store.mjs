import {queryText,offsetValue} from './validation.mjs';
import {scope,snapshotPage,snapshotTime} from './snapshot.mjs';
import {searchKind,searchRow} from './search-policy.mjs';
// Search only canonical names/identities. No emails, phones, notes, access codes or raw query logs.
// Literal strpos prevents SQL wildcard expansion; all user values are bound parameters.
export async function searchOperations(c,company,q,kind='all',offset=0){
 const co=scope(company),term=queryText(q);searchKind(kind);offsetValue(offset);
 const rows=(await c.query(`WITH authority AS (
 SELECT nullif(current_setting('app.company_id',true),'')::uuid AS co,now() AS observed
 ), records AS (
 SELECT c.company_id AS "companyId",c.id,'customer' AS kind,left(c.name,300) AS title,''::text AS subtitle,c.id AS "linkId",'customer' AS "linkKind",c.name AS searchable FROM public.clients c JOIN authority a ON c.company_id=a.co WHERE c.company_id=$1
 UNION ALL SELECT p.company_id,p.id,'property',left(coalesce(nullif(p.name,''),p.address),300),left(c.name,300),c.id,'customer',concat_ws(' ',p.name,p.address,p.city,c.name) FROM public.properties p JOIN public.clients c ON c.company_id=p.company_id AND c.id=p.client_id JOIN authority a ON p.company_id=a.co WHERE p.company_id=$1
 UNION ALL SELECT j.company_id,j.id,'job',left(j.title,300),left(c.name,300),j.id,'job',concat_ws(' ',j.title,c.name) FROM public.work_orders j JOIN public.clients c ON c.company_id=j.company_id AND c.id=j.client_id JOIN authority a ON j.company_id=a.co WHERE j.company_id=$1
 UNION ALL SELECT q.company_id,q.id,'quote',left(coalesce(nullif(q.service_name,''),'Quote'),300),left(c.name,300),q.id,'quote',concat_ws(' ',q.service_name,c.name) FROM public.estimates q JOIN public.clients c ON c.company_id=q.company_id AND c.id=q.client_id JOIN authority a ON q.company_id=a.co WHERE q.company_id=$1
 UNION ALL SELECT i.company_id,i.id,'invoice','Service invoice',left(c.name,300),i.id,'invoice',c.name FROM public.service_invoices i JOIN public.clients c ON c.company_id=i.company_id AND c.id=i.client_id JOIN authority a ON i.company_id=a.co WHERE i.company_id=$1
 ), matches AS (
 SELECT "companyId",id,kind,title,subtitle,"linkId","linkKind",CASE WHEN lower(id::text)=lower($2) THEN 0 WHEN strpos(lower(title),lower($2))=1 THEN 1 ELSE 2 END AS rank
 FROM records WHERE ($3='all' OR kind=$3) AND (strpos(lower(searchable),lower($2))>0 OR strpos(lower(id::text),lower($2))>0)
 ORDER BY rank,kind,title,id LIMIT 31 OFFSET $4
 ) SELECT a.co AS "companyId",a.observed AS "observedAt",coalesce((SELECT jsonb_agg(m ORDER BY rank,kind,title,id) FROM matches m),'[]'::jsonb) AS items FROM authority a`,[co,term,kind,offset])).rows;
 if(rows.length!==1)throw Error('Search snapshot unavailable');const observedAt=snapshotTime(rows[0],co),p=snapshotPage(rows[0].items,co,offset,r=>r.kind);
 return {...p,kind,observedAt,rows:p.rows.map(r=>searchRow(r,co))};
}
