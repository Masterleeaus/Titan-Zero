// Business-side handoff only; chatbot_appointments remains the booking authority.
// All calls require an authorized, pinned withTenant transaction. Throw to roll back.
import {createHash} from 'node:crypto';
import {createCatalogueQuote,quoteProjection} from './quote-create-store.mjs';
import {createJobFromApprovedQuote} from './quote-job-store.mjs';
import {createJobVisit,assignJobVisit,changeWorkOrder} from './job-visit-store.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bookingKey=/^[A-Za-z0-9._:-]{1,128}$/;
const fields=new Set(['clientId','propertyId','serviceId','taxRateBps','notes','expiresAt','expectedVersion']);
const validExpected=v=>v===undefined||(Number.isInteger(v)&&v>=1&&v<=2147483647);
const links='booking_id AS "bookingId",booking_version AS "bookingVersion",booking_starts_at AS "bookingStartsAt",booking_ends_at AS "bookingEndsAt",booking_staff_user_id AS "bookingStaffUserId",booking_visit_id AS "bookingVisitId",to_jsonb(estimates)->>\'supersedes_quote_id\' AS "supersedesQuoteId"';
const quoteFields=quoteProjection+','+links;
const validId=v=>typeof v==='string'&&UUID.test(v);
const time=v=>v instanceof Date&&Number.isFinite(v.getTime())?v.getTime():NaN;
function request(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!fields.has(k))||!validExpected(input.expectedVersion)||!validId(input.clientId)||!validId(input.serviceId)||(input.propertyId!=null&&!validId(input.propertyId))||!Number.isInteger(input.taxRateBps)||input.taxRateBps<0||input.taxRateBps>10000||(input.notes!=null&&(typeof input.notes!=='string'||input.notes.length>4000))||(input.expiresAt!=null&&!Number.isFinite(time(input.expiresAt))))throw TypeError('Invalid booking quote request');
 return {clientId:input.clientId.toLowerCase(),propertyId:input.propertyId?.toLowerCase()??null,serviceId:input.serviceId.toLowerCase(),taxRateBps:input.taxRateBps,notes:input.notes?.trim()||null,expiresAt:input.expiresAt??null};
}
function bookingIdentity(companyId,bookingId){if(!validId(companyId)||typeof bookingId!=='string'||!bookingKey.test(bookingId))throw TypeError('Invalid booking identity');}
async function lockBooking(c,co,b){
 return (await c.query('SELECT b.id,b.status,b.version,b.starts_at AS "startsAt",b.ends_at AS "endsAt",b.staff_user_id AS "staffUserId",b.price_cents AS "priceCents",b.currency,b.service_id AS "serviceId",b.service_version AS "serviceVersion",l.client_id AS "clientId",l.property_id AS "propertyId",l.verified_by AS "verifiedBy" FROM chatbot_appointments b LEFT JOIN chatbot_booking_customer_links l ON l.company_id=b.company_id AND l.booking_id=b.id WHERE b.company_id=$1 AND b.id=$2 FOR UPDATE OF b',[co,b])).rows[0]??null;
}
// Read-only owner/admin handoff: one tenant-scoped canonical snapshot of the
// booking contact, verified binding and latest linked quote, not a recent-list guess.
export async function readBookingHandoff(c,co,bookingId){
 bookingIdentity(co,bookingId);co=co.toLowerCase();
 const row=(await c.query(`SELECT b.company_id AS "companyId",b.id AS "bookingId",b.status,b.version,b.starts_at AS "startsAt",b.ends_at AS "endsAt",
  b.staff_user_id AS "staffUserId",b.service_id AS "serviceId",b.service_version AS "serviceVersion",b.price_cents AS "priceCents",b.currency,
  jsonb_build_object('name',b.customer_name,'email',b.customer_email,'phone',b.customer_phone) AS contact,
  CASE WHEN l.client_id IS NULL THEN NULL ELSE jsonb_build_object('clientId',l.client_id,'propertyId',l.property_id,'verifiedBy',l.verified_by) END AS binding,
  CASE WHEN q.id IS NULL THEN NULL ELSE jsonb_build_object('id',q.id,'bookingVersion',q.booking_version,'status',q.status,'clientId',q.client_id,'propertyId',q.property_id,'workOrderId',q.work_order_id) END AS "latestQuote"
  FROM chatbot_appointments b LEFT JOIN chatbot_booking_customer_links l ON l.company_id=b.company_id AND l.booking_id=b.id
  LEFT JOIN LATERAL (SELECT id,booking_version,status,client_id,property_id,work_order_id FROM estimates WHERE company_id=b.company_id AND booking_id=b.id ORDER BY booking_version DESC,id DESC LIMIT 1) q ON true
  WHERE b.company_id=$1 AND b.id=$2`,[co,bookingId])).rows[0]??null;
 if(row&&(row.companyId!==co||row.bookingId!==bookingId))throw Error('Booking handoff scope mismatch');
 return row;
}
function snapshot(b){
 const minutes=(time(b.endsAt)-time(b.startsAt))/60000;
 if(b.status!=='confirmed'||!validId(b.serviceId)||!Number.isInteger(b.serviceVersion)||b.serviceVersion<1||!Number.isInteger(b.version)||b.version<1||!Number.isInteger(minutes)||minutes<5||minutes>480||!Number.isInteger(b.priceCents)||b.priceCents<0||b.priceCents>100000000||typeof b.currency!=='string'||!(/^[A-Z]{3}$/).test(b.currency)||(b.staffUserId!=null&&!validId(b.staffUserId)))throw Error('Booking requires confirmed price, time and staff reconciliation');
 return {...b,durationMinutes:minutes};
}
function sameBooking(q,b){return q.serviceId===b.serviceId&&q.serviceVersion===b.serviceVersion&&q.bookingVersion===b.version&&time(q.bookingStartsAt)===time(b.startsAt)&&time(q.bookingEndsAt)===time(b.endsAt)&&(q.bookingStaffUserId??null)===(b.staffUserId??null)&&q.currency===b.currency&&q.subtotalCents===b.priceCents&&q.durationMinutes===b.durationMinutes;}
function sameRequest(q,i){return ['clientId','propertyId','serviceId','taxRateBps','notes'].every(k=>q[k]===i[k])&&(q.expiresAt==null?null:time(q.expiresAt))===(i.expiresAt==null?null:time(i.expiresAt));}
// Lock the booking before the quote, matching creation and job handoff.
 // Re-read the link under the quote lock; a concurrent initial link must not
 // turn an ordinary quote transition into an unchecked booking transition.
export async function lockQuoteForTransition(c,co,quoteId,next){
 if(!validId(co)||!validId(quoteId))throw TypeError('Invalid quote identity');
 co=co.toLowerCase();
 const hint=(await c.query('SELECT booking_id AS "bookingId" FROM estimates WHERE company_id=$1 AND id=$2',[co,quoteId])).rows[0];
 if(!hint)return null;
 const raw=hint.bookingId==null?null:await lockBooking(c,co,hint.bookingId);
 const q=(await c.query('SELECT '+quoteFields+',now() AS "transactionTime" FROM estimates WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,quoteId])).rows[0];
 if(!q)return null;
 if(q.bookingId!==hint.bookingId)throw Error('Booking quote requires reconciliation');
 if(q.bookingId!=null&&q.status!==next&&(next==='sent'||next==='approved')){
  if(!raw||!sameBooking(q,snapshot(raw))||q.clientId!==raw.clientId||(q.propertyId??null)!==(raw.propertyId??null))throw Error('Booking quote requires reconciliation');
 }
 return q;
}
export function makeBookingQuoteStore({createQuote=createCatalogueQuote,createJob=createJobFromApprovedQuote,createVisit=createJobVisit,assignVisit=assignJobVisit,changeJob=changeWorkOrder}={}){
 async function bindBookingCustomer(c,co,bookingId,input,actor){
  bookingIdentity(co,bookingId);co=co.toLowerCase();
  if(!input||input.verified!==true||!validExpected(input.expectedVersion)||!validId(input.clientId)||(input.propertyId!=null&&!validId(input.propertyId))||typeof actor!=='string'||!actor||actor.length>255)throw TypeError('Expected confirmed customer binding');
  const clientId=input.clientId.toLowerCase(),propertyId=input.propertyId?.toLowerCase()??null;
  const b=await lockBooking(c,co,bookingId);if(!b)return null;
  if(b.status!=='confirmed'||(input.expectedVersion!==undefined&&b.version!==input.expectedVersion))throw Error('Booking customer requires reconciliation');
  if(b.clientId){
   if(b.clientId!==clientId||(b.propertyId??null)!==propertyId)throw Error('Booking customer requires reconciliation');
   return {created:false,clientId,propertyId,verifiedBy:b.verifiedBy};
  }
  const r=(await c.query('INSERT INTO chatbot_booking_customer_links(company_id,booking_id,client_id,property_id,verified_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id,booking_id) DO NOTHING RETURNING client_id AS "clientId",property_id AS "propertyId",verified_by AS "verifiedBy"',[co,bookingId,clientId,propertyId,actor])).rows[0];
  if(r)return {created:true,...r};
  const existing=(await c.query('SELECT client_id AS "clientId",property_id AS "propertyId",verified_by AS "verifiedBy" FROM chatbot_booking_customer_links WHERE company_id=$1 AND booking_id=$2',[co,bookingId])).rows[0];
  if(!existing||existing.clientId!==clientId||existing.propertyId!==propertyId)throw Error('Booking customer requires reconciliation');
  return {created:false,...existing};
 }
 async function createQuoteForBooking(c,co,bookingId,input){
  bookingIdentity(co,bookingId);co=co.toLowerCase();const i=request(input);
  const raw=await lockBooking(c,co,bookingId);if(!raw)return null;const b=snapshot(raw);
  if(i.serviceId!==b.serviceId||(input.expectedVersion!==undefined&&b.version!==input.expectedVersion))throw Error('Booking quote requires reconciliation');
  if(!b.clientId||i.clientId!==b.clientId||i.propertyId!==(b.propertyId??null))throw Error('Booking customer requires reconciliation');
  const existing=(await c.query('SELECT '+quoteFields+' FROM estimates WHERE company_id=$1 AND booking_id=$2 ORDER BY booking_version DESC LIMIT 1 FOR UPDATE',[co,bookingId])).rows[0];
  if(existing){if(!sameBooking(existing,b)||!sameRequest(existing,i))throw Error('Booking quote requires reconciliation');return {created:false,quote:existing};}
  const key='booking_'+createHash('sha256').update(bookingId).digest('hex');
  const result=await createQuote(c,co,{...i,durationMinutes:b.durationMinutes,creationKey:key});
  if(!result)return null;
  if(!result.created||result.quote.serviceId!==b.serviceId||result.quote.serviceVersion!==b.serviceVersion||result.quote.subtotalCents!==b.priceCents||result.quote.currency!==b.currency)throw Error('Booking price or quote link requires reconciliation');
  const linked=(await c.query('UPDATE estimates SET booking_id=$3,booking_version=$4,booking_starts_at=$5,booking_ends_at=$6,booking_staff_user_id=$7,updated_at=now() WHERE company_id=$1 AND id=$2 AND booking_id IS NULL RETURNING '+quoteFields,[co,result.quote.id,bookingId,b.version,b.startsAt,b.endsAt,b.staffUserId??null])).rows[0];
  if(!linked)throw Error('Booking quote link failed');return {created:true,quote:linked};
 }
 // Read the live booking and latest immutable quote in one locked scope.
 async function reissueContext(c,co,quoteId){
  if(!validId(co)||!validId(quoteId))throw TypeError('Invalid quote identity');
  const hint=(await c.query('SELECT booking_id AS "bookingId" FROM estimates WHERE company_id=$1 AND id=$2',[co,quoteId])).rows[0];
  if(!hint?.bookingId)return null;
  const raw=await lockBooking(c,co,hint.bookingId);if(!raw)return null;
  const old=(await c.query('SELECT '+quoteFields+' FROM estimates WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,quoteId])).rows[0];
  if(!old||old.bookingId!==hint.bookingId)throw Error('Booking quote requires reconciliation');
  const latest=(await c.query('SELECT '+quoteFields+' FROM estimates WHERE company_id=$1 AND booking_id=$2 ORDER BY booking_version DESC LIMIT 1 FOR UPDATE',[co,hint.bookingId])).rows[0];
  const job=(await c.query('SELECT id FROM estimates WHERE company_id=$1 AND booking_id=$2 AND work_order_id IS NOT NULL LIMIT 1',[co,hint.bookingId])).rows[0];
  if(!latest)throw Error('Booking quote requires reconciliation');
  return {raw,old,latest,job};
 }
 async function inspectBookingQuoteReissue(c,co,quoteId){
  const x=await reissueContext(c,co,quoteId);if(!x)return null;
  const {raw,old,latest,job}=x;
  let eligible=false;
  try{const b=snapshot(raw);eligible=!job&&latest.id===old.id&&b.version>old.bookingVersion&&b.clientId===old.clientId&&(b.propertyId??null)===(old.propertyId??null)&&b.serviceId===old.serviceId&&Number.isInteger(old.taxRateBps);}catch{}
  return {quoteId:old.id,companyId:co,bookingId:raw.id,bookingVersion:raw.version,bookingStatus:raw.status,startsAt:raw.startsAt,endsAt:raw.endsAt,priceCents:raw.priceCents,currency:raw.currency,latestQuoteId:latest.id,eligible};
 }
 async function reissueBookingQuote(c,co,quoteId,expectedVersion){
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)throw TypeError('Invalid booking version');
  const x=await reissueContext(c,co,quoteId);if(!x)return null;
  const {raw,old,latest,job}=x;
  // Exact successor replay is safe even after a subsequent change. No repricing.
  const replay=(await c.query('SELECT '+quoteFields+' FROM estimates WHERE company_id=$1 AND booking_id=$2 AND booking_version=$3 AND supersedes_quote_id=$4',[co,old.bookingId,expectedVersion,old.id])).rows[0];
  if(replay)return {created:false,quote:replay};
  const b=snapshot(raw);
  if(job||latest.id!==old.id||b.version!==expectedVersion||b.version<=old.bookingVersion||b.serviceId!==old.serviceId||
     !b.clientId||b.clientId!==old.clientId||(b.propertyId??null)!==(old.propertyId??null))throw Error('Booking quote requires reconciliation');
  // New draft deliberately has no expiry; the operator reviews it and must
  // obtain a fresh customer approval. Preserve the predecessor unchanged.
  const i=request({clientId:old.clientId,propertyId:old.propertyId,serviceId:b.serviceId,taxRateBps:old.taxRateBps,notes:old.notes,expiresAt:null});
  const key='booking_'+createHash('sha256').update(JSON.stringify([old.bookingId,b.version])).digest('hex');
  const result=await createQuote(c,co,{...i,durationMinutes:b.durationMinutes,creationKey:key});
  if(!result?.created||result.quote.serviceId!==b.serviceId||result.quote.serviceVersion!==b.serviceVersion||result.quote.subtotalCents!==b.priceCents||result.quote.currency!==b.currency)throw Error('Booking price or quote link requires reconciliation');
  const linked=(await c.query('UPDATE estimates SET booking_id=$3,booking_version=$4,booking_starts_at=$5,booking_ends_at=$6,booking_staff_user_id=$7,supersedes_quote_id=$8,updated_at=now() WHERE company_id=$1 AND id=$2 AND booking_id IS NULL RETURNING '+quoteFields,[co,result.quote.id,b.id,b.version,b.startsAt,b.endsAt,b.staffUserId??null,old.id])).rows[0];
  if(!linked)throw Error('Booking quote link failed');
  return {created:true,quote:linked};
 }
 async function createJobWithBookingVisit(c,co,quoteId,title){
  if(!validId(co)||!validId(quoteId))throw TypeError('Invalid quote identity');co=co.toLowerCase();
  const hint=(await c.query('SELECT booking_id AS "bookingId" FROM estimates WHERE company_id=$1 AND id=$2',[co,quoteId])).rows[0];
  if(!hint)return null;
  if(hint.bookingId==null){
   // An ordinary quote can gain its first booking link between the hint and
   // the conversion. Pin the quote before delegating; never lock a booking
   // after a quote lock (the booked path always locks booking first).
   const current=(await c.query('SELECT booking_id AS "bookingId" FROM estimates WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,quoteId])).rows[0];
   if(!current)return null;
   if(current.bookingId!=null)throw Error('Booking quote requires reconciliation');
   return createJob(c,co,quoteId,title);
  }
  // Same lock order as booking-to-quote creation: booking, quote, job, visit.
  const raw=await lockBooking(c,co,hint.bookingId);if(!raw)throw Error('Booking quote requires reconciliation');
  const q=(await c.query('SELECT '+quoteFields+' FROM estimates WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,quoteId])).rows[0];
  if(!q||q.bookingId!==hint.bookingId||q.status!=='approved')throw Error('Quote must be approved');
  // Completed handoffs replay even if the booking has subsequently changed; never recreate a visit.
  if(q.bookingVisitId&&q.workOrderId){
   const job=await createJob(c,co,quoteId,title);
   if(!job||job.created!==false||job.id!==q.workOrderId)throw Error('Booking job handoff requires reconciliation');
   return {...job,visitId:q.bookingVisitId};
  }
  const b=snapshot(raw);
  if(!sameBooking(q,b)||q.workOrderId||q.bookingVisitId)throw Error('Booking quote requires reconciliation');
  if(!b.clientId||q.clientId!==b.clientId||(q.propertyId??null)!==(b.propertyId??null))throw Error('Booking customer requires reconciliation');
  const job=await createJob(c,co,quoteId,title);if(!job?.created)throw Error('Booking job handoff requires reconciliation');
  const visit=await createVisit(c,co,job.id,b.startsAt,b.endsAt);if(!visit?.id)throw Error('Booking visit creation failed');
  if(b.staffUserId){const assigned=await assignVisit(c,co,job.id,visit.id,b.staffUserId);if(!assigned)throw Error('Booking staff assignment failed');}
  const scheduled=await changeJob(c,co,job.id,'scheduled');if(scheduled?.status!=='scheduled')throw Error('Booking job scheduling failed');
  const updated=await c.query('UPDATE estimates SET booking_visit_id=$3,updated_at=now() WHERE company_id=$1 AND id=$2 AND booking_visit_id IS NULL RETURNING id',[co,quoteId,visit.id]);
  if(updated.rows.length!==1)throw Error('Booking visit link failed');
  return {...job,visitId:visit.id};
 }
 return {bindBookingCustomer,createQuoteForBooking,createJobWithBookingVisit,inspectBookingQuoteReissue,reissueBookingQuote};
}
export const {bindBookingCustomer,createQuoteForBooking,createJobWithBookingVisit,inspectBookingQuoteReissue,reissueBookingQuote}=makeBookingQuoteStore();
