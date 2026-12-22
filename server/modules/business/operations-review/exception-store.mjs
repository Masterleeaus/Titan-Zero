import {scope,snapshotTime,snapshotPage} from './snapshot.mjs';
import {offsetValue} from './validation.mjs';
import {bucket,bucketCounts,exceptionRow} from './exception-policy.mjs';
import {exceptionCte} from './exception-sql.mjs';
export async function readExceptionSummary(c,company){
 const co=scope(company);const rows=(await c.query(exceptionCte+`, counted AS (SELECT bucket AS key,count(*)::text AS count FROM exceptions GROUP BY bucket)
 SELECT a.co AS "companyId",a.observed AS "observedAt",coalesce((SELECT jsonb_agg(x) FROM counted x),'[]'::jsonb) AS items FROM authority a`,[co])).rows;
 if(rows.length!==1)throw Error('Exception summary unavailable');
 return {companyId:co,observedAt:snapshotTime(rows[0],co),buckets:bucketCounts(rows[0].items),countsMayOverlap:true,automaticActionAuthorized:false};
}
export async function readExceptionPage(c,company,key,offset=0){
 const co=scope(company);bucket(key);offsetValue(offset);const rows=(await c.query(exceptionCte+`, selected AS (SELECT * FROM exceptions WHERE bucket=$2 ORDER BY at ASC NULLS LAST,id LIMIT 31 OFFSET $3)
 SELECT a.co AS "companyId",a.observed AS "observedAt",coalesce((SELECT jsonb_agg(s ORDER BY at ASC NULLS LAST,id) FROM selected s),'[]'::jsonb) AS items FROM authority a`,[co,key,offset])).rows;
 if(rows.length!==1)throw Error('Exception page unavailable');const observedAt=snapshotTime(rows[0],co),p=snapshotPage(rows[0].items,co,offset,r=>r.bucket);
 return {...p,bucket:key,observedAt,rows:p.rows.map(r=>exceptionRow(r,co,key)),automaticActionAuthorized:false};
}
