import {conditions,enumValue,paging} from './validation.mjs';
import {property} from './scope.mjs';
const order=['critical','poor','fair','good','not_assessed'];
export function projectConditions(rows,co,pid){
 if(rows.length>101)throw Error('Condition group limit');const seen=new Set();
 return rows.map(r=>{if(r.companyId!==co||r.propertyId!==pid||typeof r.area!=='string'||seen.has(r.area.toLowerCase())||!Array.isArray(r.trend)||r.trend.length>4||!r.trend.length)throw Error('Invalid condition group');seen.add(r.area.toLowerCase());for(const t of r.trend)enumValue(t.condition,conditions);return r;});
}
export async function readConditions(c,co,pid,input={}){
 if(!await property(c,co,pid))return null;const {offset,limit}=paging(input);
 const rows=(await c.query(`WITH ranked AS (SELECT *,row_number() OVER(PARTITION BY lower(btrim(area)) ORDER BY created_at DESC,id DESC) AS rn FROM public.property_site_observations WHERE company_id=$1 AND property_id=$2 AND kind='condition'), grouped AS (
 SELECT company_id AS "companyId",property_id AS "propertyId",lower(btrim(area)) AS area,(array_agg(condition ORDER BY rn))[1] AS condition,(array_agg(body ORDER BY rn))[1] AS body,jsonb_agg(jsonb_build_object('condition',condition,'createdAt',created_at) ORDER BY rn) AS trend FROM ranked WHERE rn<=4 GROUP BY company_id,property_id,lower(btrim(area)))
 SELECT * FROM grouped ORDER BY CASE condition WHEN 'critical' THEN 0 WHEN 'poor' THEN 1 WHEN 'fair' THEN 2 WHEN 'good' THEN 3 ELSE 4 END,area LIMIT $3 OFFSET $4`,[co,pid,limit+1,offset])).rows;
 const groups=projectConditions(rows,co,pid);return {companyId:co,propertyId:pid,offset,limit,hasMore:groups.length>limit,rows:groups.slice(0,limit)};
}
