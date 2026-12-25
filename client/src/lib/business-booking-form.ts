// The server owns availability, prices, booking versions and collision checks.
export const bookingBase = "/api/chatbot/bookings";
export const bookingsPath = bookingBase + "/bookings";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9-]{1,64}$/;
export type Calendar = { id: number; name: string; timezone: string };
export type Slot = { start: string; end: string };
export type Booking = { id: string; calendarId: number; startsAt: string; endsAt: string; status: "confirmed" | "waitlisted" | "cancelled"; version: number; staffUserId: string | null; serviceId: string | null; serviceVersion: number | null; seriesId?: string | null; seriesIndex?: number | null; priceCents: number | null; currency: string | null };
export type Selection = { calendarId: number; serviceId: string; staffUserId: string | null; from: string; to: string; durationMinutes: number; moveBookingId?: string };
// Catalogue review is local UI state only; do not send the version to the availability or booking API.
export type ReviewedSelection = Selection & { serviceVersion: number | null };
export function reviewedSelectionMatches(s: ReviewedSelection, service: {id:string;version:number;durationMinutes:number;active:boolean}|undefined, move: Booking|null): boolean {
  if(!service||!service.active||s.serviceId!==service.id)return false;
  // A move preserves the existing appointment length, even when the catalogue has changed.
  if(move)return s.moveBookingId===move.id&&s.serviceVersion===null&&move.serviceId===s.serviceId&&move.calendarId===s.calendarId&&move.staffUserId===s.staffUserId&&Date.parse(move.endsAt)-Date.parse(move.startsAt)===s.durationMinutes*60000;
  return s.moveBookingId===undefined&&s.staffUserId!==null&&Number.isSafeInteger(s.serviceVersion)&&Number(s.serviceVersion)>0&&s.serviceVersion===service.version&&s.durationMinutes===service.durationMinutes;
}
export type Availability = { calendarId: number; timezone: string; durationMinutes: number; from: string; to: string; slots: Slot[] };
export type Operation = { method: "POST" | "PATCH"; path: string; body: Record<string, unknown>; key: string };
export type HoldRequest = { calendarId:number;staffUserId:string;startsAt:string;endsAt:string };
export type BookingHold = HoldRequest & { id:string;expiresAt:string };
export const bookingHoldsPath = bookingBase + "/holds";
export function holdRequest(a:Availability,s:Selection,timezone:string,start:string):HoldRequest {
  availabilityPath(s);
  return {calendarId:s.calendarId,staffUserId:newBookingStaff(s),...selectedSlot(a,s,timezone,start)};
}
export function verifyHoldReceipt(raw:BookingHold,requested:HoldRequest,now=Date.now()):BookingHold {
  if(!raw||!validId(raw.id)||raw.calendarId!==requested.calendarId||raw.staffUserId!==requested.staffUserId||
    epoch(raw.startsAt)!==epoch(requested.startsAt)||epoch(raw.endsAt)!==epoch(requested.endsAt)||
    epoch(raw.expiresAt)<=now||epoch(raw.expiresAt)>now+11*60_000)throw new Error("Reservation response did not match the requested slot.");
  return Object.freeze({id:raw.id,calendarId:raw.calendarId,staffUserId:raw.staffUserId,startsAt:raw.startsAt,endsAt:raw.endsAt,expiresAt:raw.expiresAt});
}
export function releaseHoldPath(id:string) {
  if(!validId(id))throw new Error("Invalid reservation identifier.");
  return bookingHoldsPath+"/"+id+"/release";
}

// Discard only the exact pending operation reviewed after a successful list refresh.
export function canDiscardBookingRetry(pending:Operation|null,reviewed:Operation|null,busy:boolean,fresh:boolean) {
  return pending!==null && pending===reviewed && !busy && fresh;
}
function validId(id: string) { return UUID.test(id); }
function validCalendar(id: number) { return Number.isSafeInteger(id) && id > 0; }
function epoch(value: string) {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error("Invalid timestamp.");
  return Date.parse(value);
}
export function utcDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Choose a valid UTC date.");
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw new Error("Choose a valid UTC date.");
  return date.toISOString();
}
export function range(from: string, to: string) {
  const start = utcDay(from), end = utcDay(to);
  const span = epoch(end) - epoch(start);
  if (span <= 0 || span > 31 * 86400000) throw new Error("Choose a positive range of at most 31 days.");
  return { from: start, to: end };
}
function validZone(zone: string) {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return typeof zone === "string" && !!zone; } catch { return false; }
}
export function calendarRows(rows: Calendar[]) {
  if (!Array.isArray(rows) || rows.some(c => !c || !validCalendar(c.id) || typeof c.name !== "string" || !validZone(c.timezone)) || new Set(rows.map(c => c.id)).size !== rows.length) throw new Error("Calendar data unavailable.");
  return rows;
}
export function availabilityPath(s: Selection) {
  const moving=s.moveBookingId!==undefined;
  if (!validCalendar(s.calendarId) || !validId(s.serviceId) || !Number.isInteger(s.durationMinutes) || s.durationMinutes < 5 || s.durationMinutes > 480 ||
    (moving ? (typeof s.moveBookingId!=="string"||!ID.test(s.moveBookingId)||(s.staffUserId!==null&&(typeof s.staffUserId!=="string"||!validId(s.staffUserId)))) : (typeof s.staffUserId!=="string"||!validId(s.staffUserId)))) throw new Error("Select a calendar, service and active staff member.");
  const span = epoch(s.to) - epoch(s.from);
  if (span <= 0 || span > 31 * 86400000) throw new Error("Invalid availability range.");
  return bookingBase + "/availability?" + new URLSearchParams({calendar_id:String(s.calendarId),...(!moving?{service_id:s.serviceId}:{}),...(s.staffUserId!==null?{staff_user_id:s.staffUserId}:{}),duration_minutes:String(s.durationMinutes),from:s.from,to:s.to});
}
export function listPath(calendarId: number, from: string, to: string, offset: number) {
  if (!validCalendar(calendarId) || !Number.isInteger(offset) || offset < 0 || offset > 1000000) throw new Error("Invalid booking list.");
  const bounds = range(from,to);
  return bookingsPath + "?" + new URLSearchParams({calendar_id:String(calendarId),...bounds,status:"all",limit:"100",offset:String(offset)});
}
export function checkedAvailability(a: Availability, s: Selection, timezone: string) {
  availabilityPath(s);
  if (!a || a.calendarId !== s.calendarId || a.timezone !== timezone || !validZone(a.timezone) || a.durationMinutes !== s.durationMinutes || epoch(a.from) !== epoch(s.from) || epoch(a.to) !== epoch(s.to) || !Array.isArray(a.slots)) throw new Error("Availability changed. Search again.");
  const seen = new Set<string>();
  for (const slot of a.slots) {
    const start = epoch(slot.start), end = epoch(slot.end);
    const key = String(start);
    if (start < epoch(s.from) || end > epoch(s.to) || end-start !== s.durationMinutes*60000 || seen.has(key)) throw new Error("Invalid availability slot.");
    seen.add(key);
  }
  return a;
}
export function bookingRows(rows: Booking[], calendarId: number) {
  if (!Array.isArray(rows) || rows.some(b => !b || typeof b.id !== "string" || !ID.test(b.id) || b.calendarId !== calendarId || !Number.isSafeInteger(b.version) || b.version < 1 || !["confirmed","waitlisted","cancelled"].includes(b.status) || epoch(b.endsAt) <= epoch(b.startsAt)) || new Set(rows.map(b=>b.id)).size !== rows.length) throw new Error("Booking list changed. Reload.");
  return rows;
}
export function bookingPath(id: string, cancel = false) {
  if (typeof id !== "string" || !ID.test(id)) throw new Error("Invalid booking identifier.");
  return bookingsPath + "/" + id + (cancel ? "/cancel" : "");
}
export function selectedSlot(a: Availability, s: Selection, timezone: string, start: string) {
  const slot = checkedAvailability(a,s,timezone).slots.find(x=>x.start===start);
  if (!slot) throw new Error("Select an available slot from the current results.");
  return { startsAt:slot.start, endsAt:slot.end };
}
function stableOperation(method: Operation["method"], path: string, body: Operation["body"], key: string): Operation {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) throw new Error("Invalid retry key.");
  return Object.freeze({method,path,body:Object.freeze(body),key});
}
function bookingContact(contact:{name:string;email:string;phone:string}) {
  const name=contact.name.trim(),email=contact.email.trim(),phone=contact.phone.trim();
  if (!name || name.length>200 || (!email&&!phone) || email.length>254 || phone.length>100 || (email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new Error("Enter a customer name and valid email or phone.");
  return Object.freeze({customer_name:name,...(email?{customer_email:email}:{}),...(phone?{customer_phone:phone}:{})});
}
function newBookingStaff(s:Selection):string {
  if(s.moveBookingId!==undefined||typeof s.staffUserId!=="string"||!validId(s.staffUserId))throw new Error("Select active staff for a new booking.");
  return s.staffUserId;
}
export function createOperation(a: Availability,s: Selection,timezone: string,start: string,contact: {name:string;email:string;phone:string},key:string) {
  return stableOperation("POST",bookingsPath,{calendarId:s.calendarId,serviceId:s.serviceId,staffUserId:newBookingStaff(s),...selectedSlot(a,s,timezone,start),status:"confirmed",metadata:bookingContact(contact)},key);
}
export function createHeldOperation(held:BookingHold,s:Selection,contact:{name:string;email:string;phone:string},key:string,now=Date.now()) {
  availabilityPath(s);
  const staffUserId=newBookingStaff(s);
  const checked=verifyHoldReceipt(held,{calendarId:s.calendarId,staffUserId,startsAt:held.startsAt,endsAt:held.endsAt},now);
  if(epoch(checked.startsAt)<epoch(s.from)||epoch(checked.endsAt)>epoch(s.to)||
    epoch(checked.endsAt)-epoch(checked.startsAt)!==s.durationMinutes*60_000)throw new Error("Reserved slot no longer matches the booking selection.");
  return stableOperation("POST",bookingsPath,{calendarId:s.calendarId,serviceId:s.serviceId,staffUserId,startsAt:checked.startsAt,endsAt:checked.endsAt,holdId:checked.id,status:"confirmed",metadata:bookingContact(contact)},key);
}
export function moveOperation(b:Booking,a:Availability,s:Selection,timezone:string,start:string,key:string) {
  bookingRows([b],s.calendarId);
  if (s.moveBookingId!==b.id || b.status!=="confirmed" || b.serviceId!==s.serviceId || b.staffUserId!==s.staffUserId || epoch(b.endsAt)-epoch(b.startsAt)!==s.durationMinutes*60000) throw new Error("Reload the original booking and choose its service, staff and duration.");
  return stableOperation("PATCH",bookingPath(b.id),{...selectedSlot(a,s,timezone,start),expectedVersion:b.version},key);
}
export function cancelOperation(b:Booking,reason:string,key:string) {
  bookingRows([b],b.calendarId);
  if (b.status!=="confirmed" || reason.trim().length>500) throw new Error("Choose a confirmed booking and a valid reason.");
  return stableOperation("POST",bookingPath(b.id,true),{expectedVersion:b.version,...(reason.trim()?{reason:reason.trim()}:{})},key);
}
/** The ledger may return the current booking on a replay, not the original
 * snapshot. A changed record is an uncertain outcome, never a fresh success.
 * Keep the immutable retry until the operator reconciles the canonical list. */
export function verifyBookingReceipt(row: Booking, op: Operation, calendarId: number): Booking {
  bookingRows([row],calendarId);
  const body=op.body;
  const fail=()=>{throw new Error("Booking response does not match the requested change. Reconcile the current booking before continuing.");};
  const sameTime=()=>typeof body.startsAt==="string"&&typeof body.endsAt==="string"&&
    epoch(row.startsAt)===epoch(body.startsAt)&&epoch(row.endsAt)===epoch(body.endsAt);
  if(op.method==="POST"&&op.path===bookingsPath){
    if(body.calendarId!==calendarId||row.status!=="confirmed"||row.version!==1||
      row.serviceId!==body.serviceId||row.staffUserId!==body.staffUserId||!sameTime()||
      !Number.isSafeInteger(row.serviceVersion)||Number(row.serviceVersion)<1||
      !Number.isSafeInteger(row.priceCents)||Number(row.priceCents)<0||
      typeof row.currency!=="string"||!/^[A-Z]{3}$/.test(row.currency))fail();
    return row;
  }
  if(typeof body.expectedVersion!=="number"||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1||row.version!==body.expectedVersion+1)fail();
  if(op.method==="PATCH"&&op.path===bookingPath(row.id)){
    if(row.status!=="confirmed"||!sameTime())fail();
  }else if(op.method==="POST"&&op.path===bookingPath(row.id,true)){
    if(row.status!=="cancelled")fail();
  }else fail();
  return row;
}
export function slotLabel(value:string,zone:string) {
  return new Intl.DateTimeFormat(undefined,{timeZone:zone,dateStyle:"medium",timeStyle:"short"}).format(new Date(epoch(value)));
}
