import {validId,offsetValue,timestamp} from './validation.mjs';
export const PAGE_SIZE=30;
export function scope(co){if(!validId(co))throw TypeError('Invalid company');return co.toLowerCase();}
export function rowScope(r,co){if(!r||r.companyId!==co||!validId(r.id)||!validId(r.linkId)||typeof r.title!=='string'||r.title.length>300||!['customer','job','quote','invoice'].includes(r.linkKind))throw Error('Invalid review row');return r;}
export function snapshotPage(rows,co,offset,kindKey){
 offsetValue(offset);if(!Array.isArray(rows)||rows.length>PAGE_SIZE+1)throw Error('Review page overflow');
 const seen=new Set();const clean=rows.map(row=>{const r=rowScope(row,co),key=kindKey(r)+':'+r.id;if(seen.has(key))throw Error('Duplicate review record');seen.add(key);return r;});
 return {companyId:co,offset,limit:PAGE_SIZE,hasMore:clean.length>PAGE_SIZE,rows:clean.slice(0,PAGE_SIZE)};
}
export function snapshotTime(row,co){if(!row||row.companyId!==co)throw Error('Review scope mismatch');return timestamp(row.observedAt);}
