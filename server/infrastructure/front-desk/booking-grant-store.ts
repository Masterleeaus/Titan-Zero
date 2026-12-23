/** #477 explicit native booking authorization bound to the current site pairing. */
import type { InTenant } from "./store-pg.ts";

export type BookingSiteGrant = { allowed:boolean; revision:string; pairedAt:string; companyId:string; connectionId:string; actorId:string };
export type BookingSiteGrantChange = { allowed:boolean; revision:string };
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION=/^-?\d{1,16}(?:\.\d{1,6})?:(?:none|-?\d{1,16}(?:\.\d{1,6})?)$/;
const ACTOR=/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/;
export function readBookingGrantInput(value:unknown):BookingSiteGrantChange|null {
  if (!value || Object.getPrototypeOf(value)!==Object.prototype) return null;
  const input=value as Record<string,unknown>;
  if (Reflect.ownKeys(input).length!==2 || typeof input.allowed!=="boolean" ||
    typeof input.revision!=="string" || !REVISION.test(input.revision)) return null;
  return {allowed:input.allowed,revision:input.revision};
}
function validateScope(companyId:string,connectionId:string,actorId:string) {
  if (![companyId,connectionId].every(id=>ID.test(id))||!ACTOR.test(actorId)) throw new Error("Invalid booking grant scope");
}

function result(rows:unknown[],companyId:string,connectionId:string,actorId:string):BookingSiteGrant|null {
  if (rows.length!==1) return null;
  const row=rows[0] as Record<string,unknown>;
  if (typeof row.allowed!=="boolean" || typeof row.revision!=="string" || !REVISION.test(row.revision) ||
    !(row.paired_at instanceof Date) || !Number.isFinite(row.paired_at.getTime())) return null;
  return {allowed:row.allowed,revision:row.revision,pairedAt:row.paired_at.toISOString(),
    companyId:companyId.toLowerCase(),connectionId:connectionId.toLowerCase(),actorId};
}

export function createBookingSiteGrantStore(inTenant:InTenant) {
  return {
    async get(companyId:string,connectionId:string,actorId:string):Promise<BookingSiteGrant|null> {
      validateScope(companyId,connectionId,actorId);
      return inTenant(companyId,async db=>{
        const role=await db.query("SELECT public.business_actor_role($1::uuid,$2) AS role",[companyId,actorId]);
        if(role.rows.length!==1||!["owner","admin"].includes(role.rows[0].role)) {
          throw Object.assign(new Error("Booking grant access denied"),{code:"42501"});
        }
        const rows=await db.query(
          `SELECT COALESCE(booking_allowed AND booking_grant_paired_at=paired_at,false) AS allowed,
           (extract(epoch FROM paired_at)::text||':'||COALESCE(extract(epoch FROM booking_grant_revision_at)::text,'none')) AS revision, paired_at
           FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid AND status='active' AND paired_at IS NOT NULL`,
          [companyId,connectionId]);
        return result(rows.rows,companyId,connectionId,actorId);
      });
    },
    async set(companyId:string,connectionId:string,actorId:string,change:BookingSiteGrantChange):Promise<BookingSiteGrant|null> {
      validateScope(companyId,connectionId,actorId);
      if(!readBookingGrantInput(change)) throw new Error("Invalid booking grant change");
      return inTenant(companyId,async db=>result((await db.query(
        "SELECT allowed,revision,paired_at FROM public.set_tzfd_booking_site_grant($1::uuid,$2::uuid,$3,$4,$5)",
        [companyId,connectionId,actorId,change.allowed,change.revision])).rows,companyId,connectionId,actorId));
    },
  };
}
