import {z} from "zod";
import {taxBasisPoints} from "./business-quote-form.ts";
import type {Booking} from "./business-booking-form";
const uid=z.string().uuid(),version=z.number().int().min(1).max(2147483647);
const ref=z.string().regex(/^[A-Za-z0-9-]{1,64}$/);
const stamp=z.string().datetime({offset:true});
const status=z.enum(["confirmed","cancelled","waitlisted"]);
const quoteStatus=z.enum(["draft","sent","approved","declined","expired"]);
const cents=z.number().int().min(0).max(2147483647);
const currency=z.string().regex(/^[A-Z]{3}$/);
const binding=z.object({clientId:uid,propertyId:uid.nullable(),verifiedBy:z.string().min(1).max(255)});
const latestQuote=z.object({id:uid,bookingVersion:version,status:quoteStatus,clientId:uid,propertyId:uid.nullable(),workOrderId:uid.nullable()});
export const handoffSchema=z.object({companyId:uid,bookingId:ref,status,version,startsAt:stamp,endsAt:stamp,staffUserId:uid.nullable(),serviceId:uid.nullable(),serviceVersion:version.nullable(),priceCents:cents.nullable(),currency:currency.nullable(),
 contact:z.object({name:z.string().max(200).nullable(),email:z.string().max(254).nullable(),phone:z.string().max(100).nullable()}),binding:binding.nullable(),latestQuote:latestQuote.nullable()});
export type BookingHandoff=z.infer<typeof handoffSchema>;
export function bookingHandoffPath(id:string,action:"handoff"|"customer-binding"|"quote"){
 return `/api/desk/business/bookings/${ref.parse(id)}/${action}`;
}
export function checkedBookingHandoff(raw:unknown,companyId:string,bookingId:string):BookingHandoff{
 const v=handoffSchema.parse(raw);
 if(v.companyId!==companyId||v.bookingId!==bookingId||Date.parse(v.startsAt)>=Date.parse(v.endsAt)||
  (v.latestQuote&&(!v.binding||v.latestQuote.bookingVersion>v.version||v.latestQuote.clientId!==v.binding.clientId||v.latestQuote.propertyId!==v.binding.propertyId)))throw Error("Booking handoff changed; reload the workspace.");
 return v;
}
export function currentHandoff(v:BookingHandoff,b:Omit<Booking,"calendarId">){
 return v.bookingId===b.id&&v.version===b.version&&v.status===b.status&&v.serviceId===b.serviceId&&v.serviceVersion===b.serviceVersion&&v.staffUserId===b.staffUserId&&v.priceCents===b.priceCents&&v.currency===b.currency&&Date.parse(v.startsAt)===Date.parse(b.startsAt)&&Date.parse(v.endsAt)===Date.parse(b.endsAt);
}
export type BindingRequest={clientId:string;propertyId:string|null;verified:true;expectedVersion:number};
export function bindingRequest(v:BookingHandoff,clientId:string,propertyId:string|null,verified:boolean):BindingRequest{
 if(v.status!=="confirmed"||v.binding||!verified)throw Error("Explicitly verify the booking customer and property.");
 return {clientId:uid.parse(clientId),propertyId:uid.nullable().parse(propertyId),verified:true,expectedVersion:v.version};
}
const bindingReceipt=binding.extend({companyId:uid,bookingId:ref,bookingVersion:version,created:z.boolean()});
export function checkedBindingReceipt(raw:unknown,v:BookingHandoff,input:BindingRequest,actorId:string){
 const r=bindingReceipt.parse(raw);
 if(r.companyId!==v.companyId||r.bookingId!==v.bookingId||r.bookingVersion!==input.expectedVersion||r.clientId!==input.clientId||
  r.propertyId!==input.propertyId||(r.created&&r.verifiedBy!==actorId))throw Error("Customer binding receipt could not be verified.");
 return r;
}
export type BookingQuoteRequest={clientId:string;propertyId:string|null;serviceId:string;expectedVersion:number;taxRateBps:number;notes:string|null;expiresAt:null};
export function canDraftBookingQuote(v:BookingHandoff){
 const minutes=(Date.parse(v.endsAt)-Date.parse(v.startsAt))/60000;
 return v.status==="confirmed"&&!!v.binding&&!v.latestQuote&&!!v.serviceId&&v.serviceVersion!==null&&v.priceCents!==null&&!!v.currency&&Number.isInteger(minutes)&&minutes>=5&&minutes<=480;
}
export function bookingQuoteRequest(v:BookingHandoff,taxPercent:string,notes:string):BookingQuoteRequest{
 if(!canDraftBookingQuote(v)||!v.binding||!v.serviceId||notes.length>4000)throw Error("Review the confirmed binding, service and booking price first.");
 return {clientId:v.binding.clientId,propertyId:v.binding.propertyId,serviceId:v.serviceId,expectedVersion:v.version,taxRateBps:taxBasisPoints(taxPercent),notes:notes.trim()||null,expiresAt:null};
}
const quoteReceipt=z.object({created:z.boolean(),quote:z.object({id:uid,companyId:uid,bookingId:ref,bookingVersion:version,clientId:uid,propertyId:uid.nullable(),serviceId:uid,serviceVersion:version,bookingStartsAt:stamp,bookingEndsAt:stamp,bookingStaffUserId:uid.nullable(),durationMinutes:z.number().int(),status:quoteStatus,currency,subtotalCents:cents,taxCents:cents,totalCents:cents,taxRateBps:z.number().int(),notes:z.string().nullable(),expiresAt:z.null(),workOrderId:uid.nullable()}).passthrough()});
export function checkedBookingQuoteReceipt(raw:unknown,v:BookingHandoff,input:BookingQuoteRequest){
 const receipt=quoteReceipt.parse(raw),q=receipt.quote;
 if(q.companyId!==v.companyId||q.bookingId!==v.bookingId||q.bookingVersion!==input.expectedVersion||q.clientId!==input.clientId||q.propertyId!==input.propertyId||q.serviceId!==input.serviceId||q.serviceVersion!==v.serviceVersion||q.bookingStaffUserId!==v.staffUserId||
  Date.parse(q.bookingStartsAt)!==Date.parse(v.startsAt)||Date.parse(q.bookingEndsAt)!==Date.parse(v.endsAt)||q.durationMinutes!==(Date.parse(v.endsAt)-Date.parse(v.startsAt))/60000||
  q.currency!==v.currency||q.subtotalCents!==v.priceCents||q.taxRateBps!==input.taxRateBps||q.taxCents!==Math.round(q.subtotalCents*input.taxRateBps/10000)||q.totalCents!==q.subtotalCents+q.taxCents||q.notes!==input.notes||
  (receipt.created&&(q.status!=="draft"||q.workOrderId!==null)))throw Error("Booking quote receipt could not be verified. Reload the exact booking handoff.");
 return receipt;
}
