import {listServices,readService} from '../service-catalogue.mjs';
import {latestRevision,listRevisions} from './revision-read.mjs';
import {buildScopePreview} from './preview-policy.mjs';
import {ids} from './validation.mjs';
export async function scopeServices(c,co,offset){const rows=await listServices(c,co,{includeInactive:true,offset,limit:31});if(rows.some(r=>r.companyId!==co)||rows.length>31)throw Error('Service scope mismatch');return {companyId:co,offset,limit:30,hasMore:rows.length>30,rows:rows.slice(0,30)};}
export async function scopeTemplates(c,co,serviceId,offset){if(!await readService(c,co,serviceId))return null;return listRevisions(c,co,serviceId,offset);}
export async function previewRevision(c,co,serviceId,templateId,input){ids(co,serviceId,templateId);const service=await readService(c,co,serviceId,true);if(!service)return null;const rev=await latestRevision(c,co,serviceId,templateId);if(!rev)return null;return buildScopePreview(co,service,rev,input);}
