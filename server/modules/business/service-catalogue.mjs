import { unchangedBusinessRow } from './business-mutation-result.mjs';
import { isServiceLabel } from './service-label.mjs';
// Original target implementation. All calls require a pinned withTenant transaction
// plus upstream current membership/action authorization. No public route or auth bypass.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ["name", "description", "pricingMode", "rateCents", "currency", "durationMinutes", "active"];
const SELECT = 'id, company_id AS "companyId", name, description, pricing_mode AS "pricingMode", rate_cents AS "rateCents", currency, duration_minutes AS "durationMinutes", active, version';
function id(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw new TypeError("Invalid identifier");
  return value;
}
function whole(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError("Invalid integer");
  return value;
}
export function validateService(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !FIELDS.includes(k))) throw new TypeError("Invalid service");
  const {name, description = null, pricingMode, rateCents, currency, durationMinutes, active = true} = input;
  if (!isServiceLabel(name) ||
      (description !== null && (typeof description !== "string" || description.length > 5000)) ||
      !["fixed","hourly"].includes(pricingMode) || typeof currency !== "string" ||
      !/^[A-Z]{3}$/.test(currency) || typeof active !== "boolean") throw new TypeError("Invalid service fields");
  return {name:name.trim(),description,pricingMode,rateCents:whole(rateCents,0,100000000),
    currency,durationMinutes:whole(durationMinutes,5,480),active};
}
function values(v) { return [v.name,v.description,v.pricingMode,v.rateCents,v.currency,v.durationMinutes,v.active]; }
export async function listServices(client, companyId, {includeInactive = false, limit = 100, offset = 0} = {}) {
  id(companyId);
  if (typeof includeInactive !== "boolean") throw new TypeError("Invalid filter");
  const result = await client.query('SELECT '+SELECT+' FROM business_services WHERE company_id=$1 AND ($2::boolean OR active) ORDER BY name,id LIMIT $3 OFFSET $4',
    [companyId,includeInactive,whole(limit,1,100),whole(offset,0,100000)]);
  return result.rows;
}
export async function findActiveService(client, companyId, serviceId) {
  const result = await client.query('SELECT '+SELECT+' FROM business_services WHERE company_id=$1 AND id=$2 AND active',
    [id(companyId),id(serviceId)]);
  return result.rows[0] ?? null;
}
export async function createService(client, companyId, input) {
  const v = validateService(input);
  const result = await client.query('INSERT INTO business_services (company_id,name,description,pricing_mode,rate_cents,currency,duration_minutes,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING '+SELECT,
    [id(companyId),...values(v)]);
  return result.rows[0];
}
// Optional client-generated creation identity is a canonical row ID, not a
// second ledger. Exact replay is a no-op; a different or edited row conflicts.
export async function createServiceOnce(client, companyId, creationId, input) {
  const v=validateService(input);
  id(companyId);id(creationId);
  // Both the primary key and (company_id,id) unique index can win a concurrent
  // insert. Handle either conflict, then prove exact replay with the scoped read.
  const inserted=await client.query('INSERT INTO business_services (company_id,id,name,description,pricing_mode,rate_cents,currency,duration_minutes,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING '+SELECT,[companyId,creationId,...values(v)]);
  if(inserted.rows.length===1)return inserted.rows[0];
  const row=await readService(client,companyId,creationId,true);
  if(!row||row.version!==1||FIELDS.some(k=>row[k]!==v[k]))return null;
  return unchangedBusinessRow(row);
}
export async function readService(client,companyId,serviceId,lock=false){
  const result=await client.query('SELECT '+SELECT+' FROM business_services WHERE company_id=$1 AND id=$2'+(lock?' FOR SHARE':''),[id(companyId),id(serviceId)]);
  return result.rows[0]??null;
}
// Full replacement with optimistic version; archive via active:false. No hard delete.
export async function replaceService(client, companyId, serviceId, expectedVersion, input) {
  const v = validateService(input);
  const result = await client.query('UPDATE business_services SET name=$4,description=$5,pricing_mode=$6,rate_cents=$7,currency=$8,duration_minutes=$9,active=$10,version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2 AND version=$3 RETURNING '+SELECT,
    [id(companyId),id(serviceId),whole(expectedVersion,1,2147483646),...values(v)]);
  return result.rows[0] ?? null;
}
