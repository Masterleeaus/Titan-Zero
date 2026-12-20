import {ids,text,timestamp} from './validation.mjs';
import {job,visitBelongs,scoped,audit,conflict} from './scope.mjs';
import {captureInput} from './note-policy.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export const noteCols='id,company_id AS "companyId",job_id AS "jobId",visit_id AS "visitId",actor_id AS "actorId",source,original_text AS "originalText",consent_confirmed AS "consentConfirmed",created_at AS "createdAt"';
export function noteRow(r,co,j){const row=scoped(r,co,j);if(!row)return null;return {...row,...captureInput(row),createdAt:timestamp(row.createdAt)};}
export async function readNote(c,co,j,id){ids(co,j,id);const rows=(await c.query('SELECT '+noteCols+' FROM public.field_capture_notes WHERE company_id=$1 AND job_id=$2 AND id=$3',[co,j,id])).rows;if(rows.length>1)throw Error('Duplicate capture');return noteRow(rows[0],co,j);}
export async function createNote(c,co,j,actor,input){
 const v=captureInput(input);text(actor,255);if(!await job(c,co,j))return null;
 const same=r=>r&&r.actorId===actor&&Object.entries(v).every(([k,x])=>r[k]===x);
 const existing=await readNote(c,co,j,v.id);if(existing){if(!same(existing))conflict();return existing;}
 if(v.visitId!==null&&!await visitBelongs(c,co,j,v.visitId))throw new BusinessHttpError(422,'Invalid capture visit');
 const inserted=noteRow((await c.query('INSERT INTO public.field_capture_notes(id,company_id,job_id,visit_id,actor_id,source,original_text,consent_confirmed) VALUES($1,$2,$3,$4,$5,$6,$7,true) ON CONFLICT DO NOTHING RETURNING '+noteCols,[v.id,co,j,v.visitId,actor,v.source,v.originalText])).rows[0],co,j);
 if(inserted){await audit(c,co,actor,'note',inserted.id);return inserted;}
 const raced=await readNote(c,co,j,v.id);if(!same(raced))conflict();return raced;
}
