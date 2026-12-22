import {rowScope} from './snapshot.mjs';
export const searchKinds=['all','customer','property','job','quote','invoice'];
export function searchKind(v){if(!searchKinds.includes(v))throw TypeError('Invalid search kind');return v;}
export function searchRow(r,co){
 rowScope(r,co);if(!searchKinds.slice(1).includes(r.kind)||typeof r.subtitle!=='string'||r.subtitle.length>300||!Number.isInteger(r.rank)||r.rank<0||r.rank>2)throw Error('Invalid search row');
 const expected=r.kind==='property'?'customer':r.kind;
 if(r.linkKind!==expected||(r.kind!=='property'&&r.linkId!==r.id))throw Error('Invalid search target');
 return {companyId:r.companyId,id:r.id,kind:r.kind,title:r.title,subtitle:r.subtitle,linkKind:r.linkKind,linkId:r.linkId};
}
