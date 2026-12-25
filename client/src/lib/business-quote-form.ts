// Client inputs only: the server owns immutable price snapshots and all totals.
export const quotesPath = "/api/desk/business/quotes";
export const multilineQuotesPath = quotesPath + "/multiline";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type QuoteStatus = "draft" | "sent" | "approved" | "declined" | "expired";
export type Quote = {
  id: string; companyId: string; clientId: string; propertyId: string | null;
  bookingId?:string|null; bookingVersion?:number|null; supersedesQuoteId?:string|null;
  workOrderId: string | null; status: QuoteStatus; currency: string | null;
  subtotalCents: number; taxCents: number; totalCents: number;
  serviceId: string | null; serviceName: string | null; serviceVersion: number | null;
  durationMinutes: number | null; taxRateBps: number | null;
  multilineSnapshot?: { version: 1; discountBps: number; lines: Array<{id:string;serviceName:string;quantity:number;durationMinutes:number;grossMinor:number;lineDiscountMinor:number;quoteDiscountMinor:number;subtotalMinor:number;taxMinor:number;totalMinor:number}> } | null;
  sentAt: string | null; expiresAt: string | null; notes: string | null;
};
export type QuoteFields = { clientId: string; propertyId: string; serviceId: string; duration: string; taxPercent: string; notes: string; expiresAt: string };
export const emptyQuote = (): QuoteFields => ({ clientId: "", propertyId: "", serviceId: "", duration: "", taxPercent: "", notes: "", expiresAt: "" });
export function quotePath(id: string, action: "status" | "job" | "reissue") {
  if (!UUID.test(id)) throw new Error("Invalid quote identifier");
  return quotesPath + "/" + id + "/" + action;
}
export function taxBasisPoints(value: string) {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) throw new Error("Enter an explicit tax percentage (0–100).");
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps > 10000) throw new Error("Tax percentage cannot exceed 100.");
  return bps;
}
export function quotePayload(f: QuoteFields, creationKey: string, now = Date.now()) {
  if (!UUID.test(f.clientId) || !UUID.test(f.serviceId) || (f.propertyId && !UUID.test(f.propertyId))) throw new Error("Select a customer, service and valid optional property.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(creationKey) || creationKey.startsWith("booking_")) throw new Error("Invalid quote creation key.");
  const durationMinutes = Number(f.duration);
  if (!/^\d{1,3}$/.test(f.duration) || durationMinutes < 5 || durationMinutes > 480) throw new Error("Duration must be 5–480 whole minutes.");
  if (f.notes.length > 4000) throw new Error("Notes are too long.");
  const expires = f.expiresAt ? new Date(f.expiresAt) : null;
  if (expires && (!Number.isFinite(expires.getTime()) || expires.getTime() <= now)) throw new Error("Expiry must be in the future.");
  return { clientId: f.clientId, propertyId: f.propertyId || null, serviceId: f.serviceId, durationMinutes, taxRateBps: taxBasisPoints(f.taxPercent), creationKey, notes: f.notes.trim() || null, expiresAt: expires?.toISOString() ?? null };
}
export type QuoteLineFields = {id:string;serviceId:string;duration:string;quantity:string;discountPercent:string;taxPercent:string};
export function multilineQuotePayload(f:QuoteFields, lines:QuoteLineFields[], discountPercent:string, creationKey:string, now=Date.now()){
  if(lines.length<1||lines.length>200||new Set(lines.map(l=>l.id.toLowerCase())).size!==lines.length)throw new Error("Enter 1–200 distinct quote lines.");
  const normalized=lines.map(l=>{
    if(!UUID.test(l.id)||!UUID.test(l.serviceId)||!/^\d{1,3}$/.test(l.duration)||Number(l.duration)<5||Number(l.duration)>480||!/^\d{1,7}$/.test(l.quantity)||Number(l.quantity)<1||Number(l.quantity)>1000000)throw new Error("Each line requires a service, 5–480 minutes and a positive whole quantity.");
    return {id:l.id,serviceId:l.serviceId,durationMinutes:Number(l.duration),quantity:Number(l.quantity),discountBps:taxBasisPoints(l.discountPercent),taxBps:taxBasisPoints(l.taxPercent)};
  });
  const base=quotePayload({...f,serviceId:lines[0].serviceId,duration:lines[0].duration,taxPercent:lines[0].taxPercent},creationKey,now);
  return {clientId:base.clientId,propertyId:base.propertyId,creationKey:base.creationKey,notes:base.notes,expiresAt:base.expiresAt,discountBps:taxBasisPoints(discountPercent),lines:normalized};
}
export type QuoteRequest = ReturnType<typeof quotePayload> | ReturnType<typeof multilineQuotePayload>;
export function quoteActions(q: Pick<Quote, "status" | "expiresAt">, now = Date.now()): Exclude<QuoteStatus, "draft">[] {
  const expiry = q.expiresAt === null ? null : Date.parse(q.expiresAt);
  if (expiry !== null && !Number.isFinite(expiry)) return [];
  const expired = expiry !== null && expiry <= now;
  if (q.status === "draft") return expired ? [] : ["sent"];
  if (q.status === "sent") return expired ? ["expired"] : ["approved", "declined"];
  return [];
}
export function canCreateLinkedJob(q: Pick<Quote, "status" | "workOrderId" | "currency">, busy: boolean, stale: boolean): boolean {
  return !busy && !stale && q.status === "approved" && !q.workOrderId && !!q.currency;
}
export function canConfirmQuoteStatus(q: Pick<Quote, "status" | "expiresAt">, status: Exclude<QuoteStatus, "draft">, busy: boolean, stale: boolean, now=Date.now()): boolean {
  return !busy && !(stale && (status === "sent" || status === "approved")) && quoteActions(q, now).includes(status);
}
// Resolve the quote's exact customer/property from the current scoped directory,
// not from the first property or a stale selection in the quote creation form.
export function checkedQuoteOwnerContext(q: Pick<Quote, "companyId" | "clientId" | "propertyId">, value: unknown) {
  if (!value || typeof value !== "object") throw Error("Quote customer is unavailable.");
  const customer = value as { id?: unknown; companyId?: unknown; name?: unknown; properties?: unknown };
  if (customer.id !== q.clientId || customer.companyId !== q.companyId || typeof customer.name !== "string" || !Array.isArray(customer.properties)) throw Error("Quote customer changed. Reload the workspace.");
  const properties = customer.properties as Array<{id?: unknown; companyId?: unknown; clientId?: unknown; address?: unknown; name?: unknown; city?: unknown; state?: unknown; zip?: unknown}>;
  if (properties.some(p => !p || typeof p.id !== "string" || p.companyId !== q.companyId || p.clientId !== q.clientId)) throw Error("Quote property scope changed. Reload the workspace.");
  if (q.propertyId === null) return {customerName:customer.name, property:null};
  const matches = properties.filter(p => p.id === q.propertyId);
  const property = matches[0];
  if (matches.length !== 1 || typeof property.address !== "string" || !property.address.trim()) throw Error("The selected quote property could not be verified. Review the customer record.");
  return {customerName:customer.name, property:{id:q.propertyId, address:property.address, name:typeof property.name === "string" ? property.name : null, locality:[property.city,property.state,property.zip].filter((part):part is string=>typeof part === "string"&&!!part.trim()).join(" ")}};
}
export function quoteOwnerReviewMatches(reviewed: string | null, current: ReturnType<typeof checkedQuoteOwnerContext> | null) {
  return reviewed !== null && current !== null && reviewed === JSON.stringify(current);
}
// Both first creation and a backend replay return the same persisted work-order
// identity. A success response alone is not proof of the quote-to-job link.
export function checkedQuoteJobReceipt(value: unknown, current: unknown, expected: Pick<Quote,"id"|"companyId">) {
  if (!value || typeof value !== "object" || !current || typeof current !== "object") throw Error("Job receipt could not be verified. Refresh the quote before retrying.");
  const receipt = value as {id?:unknown;created?:unknown};
  const quote = current as Partial<Quote>;
  if (typeof receipt.id !== "string" || !UUID.test(receipt.id) || typeof receipt.created !== "boolean" || quote.id !== expected.id || quote.companyId !== expected.companyId || quote.status !== "approved" || quote.workOrderId !== receipt.id) throw Error("Job receipt could not be verified. Refresh the quote before retrying.");
  return {id:receipt.id,created:receipt.created};
}
export function jobTitle(value: string) {
  const title = value.trim();
  if (!title || title.length > 200) throw new Error("Enter a job title of 1–200 characters.");
  return title;
}

// Quote totals can exceed the catalogue's per-rate ceiling.
export function quoteMoney(cents: number, currency: string | null) {
  if (!currency || !/^[A-Z]{3}$/.test(currency) || !Number.isSafeInteger(cents) || cents < 0 || cents > 2147483647) return "Amount unavailable";
  return currency + " " + Math.floor(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}


// Follow the existing invoice recovery contract: one company-wide journal/lock,
// bound to its originating actor. Never adopt another actor's uncertain write.
type QuoteRetryStorage = Pick<Storage,"getItem"|"setItem"|"removeItem">;
export function quoteRetryKey(companyId:string) {
  if(!UUID.test(companyId))throw Error("Invalid quote company.");
  return "business-quote-retry:"+companyId;
}
function validateQuoteActor(actorId:string) {
  if(typeof actorId!=="string"||!actorId||actorId.length>128||actorId.trim()!==actorId||/\s/.test(actorId))throw Error("Invalid quote actor.");
}
function validatedRetry(value:unknown):QuoteRequest {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid saved quote.");
  const q=value as QuoteRequest;
  if(typeof q.clientId!=="string"||typeof q.creationKey!=="string"||(q.propertyId!==null&&typeof q.propertyId!=="string")||
    (q.notes!==null&&typeof q.notes!=="string")||(q.expiresAt!==null&&typeof q.expiresAt!=="string"))throw Error("Invalid saved quote.");
  const fields={...emptyQuote(),clientId:q.clientId,propertyId:q.propertyId??"",notes:q.notes??"",expiresAt:q.expiresAt??""};
  // The original expiry may have passed; preserve exact replay rather than
  // manufacture a fresh quote. The server checks expiry for a new record.
  const normalized="lines" in q?
    multilineQuotePayload(fields,q.lines.map(l=>({id:l.id,serviceId:l.serviceId,duration:String(l.durationMinutes),quantity:String(l.quantity),discountPercent:String(l.discountBps/100),taxPercent:String(l.taxBps/100)})),String(q.discountBps/100),q.creationKey,-Infinity):
    quotePayload({...fields,serviceId:q.serviceId,duration:String(q.durationMinutes),taxPercent:String(q.taxRateBps/100)},q.creationKey,-Infinity);
  if(JSON.stringify(normalized)!==JSON.stringify(q))throw Error("Saved quote is not an exact validated request.");
  return normalized;
}
export function readQuoteRetry(companyId:string,actorId:string,storage:QuoteRetryStorage):QuoteRequest|null {
  validateQuoteActor(actorId);
  const raw=storage.getItem(quoteRetryKey(companyId));
  if(raw===null)return null;
  if(raw.length>100000)throw Error("Invalid saved quote.");
  const entry=JSON.parse(raw) as {version?:unknown;actorId?:unknown;companyId?:unknown;request?:unknown};
  if(!entry||entry.version!==1||entry.actorId!==actorId||entry.companyId!==companyId)
    throw Error("A saved quote belongs to another or unverified session. Ask the originating user to reconcile it.");
  return validatedRetry(entry.request);
}
function sameQuoteRequest(a:QuoteRequest,b:QuoteRequest) {return JSON.stringify(a)===JSON.stringify(b);}
export function clearQuoteRetry(companyId:string,actorId:string,expected:QuoteRequest,storage:QuoteRetryStorage) {
  const pending=readQuoteRetry(companyId,actorId,storage);
  if(!pending||!sameQuoteRequest(pending,expected))throw Error("Saved quote changed. Refresh before reconciling.");
  storage.removeItem(quoteRetryKey(companyId));
  if(storage.getItem(quoteRetryKey(companyId))!==null)throw Error("Saved quote could not be cleared.");
}
// Caller holds the company-wide Web Lock and checks the authenticated scope.
export async function executeQuoteAttempt(companyId:string,actorId:string,request:QuoteRequest,retry:boolean,storage:QuoteRetryStorage,
  send:(request:QuoteRequest)=>Promise<unknown>) {
  const exact=validatedRetry(request),pending=readQuoteRetry(companyId,actorId,storage);
  if(retry&&(!pending||!sameQuoteRequest(pending,exact)))throw Error("Pending quote changed. Refresh before retrying.");
  if(!retry&&pending)throw Error("Another quote is pending. Reconcile it before creating a new quote.");
  storage.setItem(quoteRetryKey(companyId),JSON.stringify({version:1,companyId,actorId,request:exact}));
  const saved=readQuoteRetry(companyId,actorId,storage);
  if(!saved||!sameQuoteRequest(saved,exact))throw Error("Quote retry could not be saved.");
  const response=await send(exact) as {created?:unknown;quote?:Quote};
  const row=response?.quote;
  if(typeof response?.created!=="boolean"||!row||!UUID.test(row.id)||row.companyId!==companyId||
    row.clientId!==exact.clientId||row.propertyId!==exact.propertyId||
    (!("lines" in exact)&&row.serviceId!==exact.serviceId))throw Error("Quote receipt could not be confirmed.");
  try {clearQuoteRetry(companyId,actorId,exact,storage);}
  catch{return {id:row.id,warning:"Quote saved, but the retry could not be cleared. Reconcile before creating another."};}
  return {id:row.id,warning:null};
}

export function quoteDetailPath(id:string){
 if(!UUID.test(id))throw Error("Enter a complete quote reference.");
 return quotesPath+"/"+id.toLowerCase();
}
export type ReissuePreview={quoteId:string;companyId:string;bookingId:string;bookingVersion:number;bookingStatus:string;startsAt:string;endsAt:string;priceCents:number|null;currency:string|null;latestQuoteId:string;eligible:boolean};
export function checkedReissuePreview(value:ReissuePreview,q:Quote):ReissuePreview{
 if(!value||value.quoteId!==q.id||value.companyId!==q.companyId||value.bookingId!==q.bookingId||!UUID.test(value.latestQuoteId)||
 !Number.isSafeInteger(value.bookingVersion)||value.bookingVersion<1||typeof value.eligible!=="boolean"||
 !["confirmed","cancelled","waitlisted"].includes(value.bookingStatus)||!Number.isFinite(Date.parse(value.startsAt))||
 !Number.isFinite(Date.parse(value.endsAt))||Date.parse(value.endsAt)<=Date.parse(value.startsAt)||
 (value.eligible&&(value.latestQuoteId!==q.id||value.bookingStatus!=="confirmed"||value.bookingVersion<=Number(q.bookingVersion)||
 !Number.isSafeInteger(value.priceCents)||Number(value.priceCents)<0||typeof value.currency!=="string"||!/^[A-Z]{3}$/.test(value.currency))))throw Error("Booking quote preview unavailable.");
 return value;
}
