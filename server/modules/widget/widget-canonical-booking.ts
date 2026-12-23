/** #196: widget booking uses only the canonical calendar, with a live browser
 * session and owning widget pinned on the same transaction as the write. */
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isCompanyId, DEFAULT_APP_ROLE } from "../../infrastructure/database/tenant-context.ts";
import { emitBridgeEvent } from "../../connectors/bridge/event-bus.ts";
import { captureLead } from "../../connectors/leads/lead-capture.ts";
import { offsetAt, wallPartsOf } from "../chatbot/bookings/availability.ts";
import { createBookingService } from "../chatbot/bookings/booking-service.ts";
import { createDrizzleBookingStorage } from "../chatbot/bookings/drizzle-booking-storage.ts";
import { isBookingsEnabled } from "../chatbot/bookings/flags.ts";
import { ChatbotError } from "../chatbot/chatbot-scope.ts";
import { isWidgetDomainAllowed } from "./domain-gate.ts";

export const WIDGET_BOOKING_MINUTES = 30;
export interface WidgetBookingRequest {
  sessionId: string; sessionToken: string; requestDomain: string;
  customerName: string; customerPhone: string; customerEmail: string | null;
  date: string; time: string; notes: string | null;
}
export type WidgetBookingResult =
  | { ok:true; status:200; appointmentId:string; companyId:string; startsAt:Date; timezone:string; replayed:boolean }
  | { ok:false; status:400|403|404|409|422|503; message:string };
export interface WidgetBookingDeps {
  db: NodePgDatabase<Record<string,unknown>>;
  env?: Readonly<Record<string,string|undefined>>;
  now?:()=>Date;
  bridgeEvent?:typeof emitBridgeEvent;
  lead?:typeof captureLead;
}
type Binding = {widget_id:string;widget_company:string|null;session_company:string|null;session_user:string;widget_user:string;
 session_token:string;session_status:string;widget_status:string;booking_enabled:boolean;started_ms:number|null;ended:boolean;
 created_ms:number;max_duration:number;allowed_domains:string[];visitor_domain:string|null};
const DATE=/^(\d{4})-(\d{2})-(\d{2})$/;
const TIME=/^([01]\d|2[0-3]):([0-5]\d)$/;
const SESSION_TOKEN=/^ws_[A-Za-z0-9_-]{32}$/;
const DAY=86400000;
const MAX_SETUP_MS=120000;
const refuse=(status:400|403|404|409|422|503,message:string):WidgetBookingResult=>({ok:false,status,message});
const hash=(...parts:string[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const UNAVAILABLE="Booking by voice isn't available right now. Please contact the business. Do not assume an appointment was made.";
const RECONCILE="An earlier booking request may already exist or have changed. Please check with the business before booking again.";
const INVALID_TIME="Please provide a valid, unambiguous date (YYYY-MM-DD) and time (HH:MM) in the business's timezone.";
const equalToken=(a:unknown,b:string)=>typeof a==="string"&&SESSION_TOKEN.test(a)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));

/** A strict civil time must map to exactly one instant. Reject impossible calendar
 * dates, DST gaps and repeated wall times rather than silently moving a booking. */
export function exactWidgetWallTime(date:string,time:string,timezone:string):Date|null {
 const d=DATE.exec(date),t=TIME.exec(time);if(!d||!t)return null;
 const [,ys,ms,ds]=d,[,hs,mins]=t;
 const year=Number(ys),month=Number(ms),day=Number(ds),hour=Number(hs),minute=Number(mins);
 if(year<1970||month<1||month>12||day<1||day>31)return null;
 const guess=Date.UTC(year,month-1,day,hour,minute),utc=new Date(guess);
 if(utc.getUTCFullYear()!==year||utc.getUTCMonth()+1!==month||utc.getUTCDate()!==day)return null;
 try{
  const offsets=new Set([-2,-1,0,1,2].map(delta=>offsetAt(new Date(guess+delta*DAY),timezone)));
  const matches=[...offsets].map(offset=>new Date(guess-offset)).filter(instant=>{
   const wall=wallPartsOf(instant,timezone);return wall.year===year&&wall.month===month&&wall.day===day&&wall.hour===hour&&wall.minute===minute&&wall.second===0;
  });
  return matches.length===1?matches[0]:null;
 }catch{return null;}
}

function currentWidget(b:Binding,request:WidgetBookingRequest,when:Date):boolean {
 const started=b.started_ms??NaN,created=b.created_ms,now=when.getTime();
 return b.session_status==="active"&&b.widget_status==="active"&&b.booking_enabled===true&&b.ended===false&&
 isCompanyId(b.widget_company)&&b.session_company===b.widget_company&&b.session_user===b.widget_user&&
 Number.isSafeInteger(b.max_duration)&&b.max_duration>=10&&b.max_duration<=3600&&
 Number.isFinite(started)&&Number.isFinite(created)&&started>=created&&started-created<=MAX_SETUP_MS&&started<=now&&now<started+b.max_duration*1000&&now<created+MAX_SETUP_MS+b.max_duration*1000&&
 Array.isArray(b.allowed_domains)&&isWidgetDomainAllowed(b.allowed_domains,request.requestDomain)&&
 (!b.visitor_domain||b.visitor_domain===request.requestDomain);
}
export async function bookWidgetAppointment(deps:WidgetBookingDeps,request:WidgetBookingRequest):Promise<WidgetBookingResult>{
 const env=deps.env??process.env,now=deps.now??(()=>new Date());
 if(!isBookingsEnabled(env)||(env.DESK_APP_DB_ROLE??DEFAULT_APP_ROLE)!==DEFAULT_APP_ROLE)return refuse(503,UNAVAILABLE);
 if(!isCompanyId(request.sessionId)||!SESSION_TOKEN.test(request.sessionToken)||!DATE.test(request.date)||!TIME.test(request.time))return refuse(400,INVALID_TIME);
 const afterCommit:Array<Parameters<typeof emitBridgeEvent>>=[];
 let outcome:WidgetBookingResult;
 try{
  outcome=await deps.db.transaction(async tx=>{
   await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
   // Owner-only lookup establishes current site/session identity before dropping
   // to desk_app. Both rows remain locked until the canonical write commits.
   const bindings=await tx.execute<Binding>(sql`SELECT w.id AS widget_id,w.company_id::text AS widget_company,s.company_id::text AS session_company,
    s.user_id AS session_user,w.user_id AS widget_user,s.session_token,s.status AS session_status,w.status AS widget_status,
    w.appointment_booking_enabled AS booking_enabled,(extract(epoch FROM s.started_at AT TIME ZONE 'UTC')*1000)::float8 AS started_ms,
    s.ended_at IS NOT NULL AS ended,(extract(epoch FROM s.created_at AT TIME ZONE 'UTC')*1000)::float8 AS created_ms,w.max_call_duration AS max_duration,
    w.allowed_domains,s.visitor_domain FROM public.widget_call_sessions s JOIN public.website_widgets w ON w.id=s.widget_id
    WHERE s.id=${request.sessionId} FOR UPDATE OF s,w`);
   const b=bindings.rows[0];
   if(bindings.rows.length!==1||!b||!equalToken(b.session_token,request.sessionToken))return refuse(404,"Session not found");
   if(!currentWidget(b,request,now())||!isCompanyId(b.widget_company))return refuse(403,UNAVAILABLE);
   const companyId=b.widget_company;
   const role=await tx.execute(sql`SELECT rolname FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls`);
   if(role.rows.length!==1)return refuse(503,UNAVAILABLE);
   await tx.execute(sql`SET LOCAL ROLE desk_app`);
   await tx.execute(sql`SELECT set_config('app.company_id', ${companyId}, true)`);
   const service=createBookingService({storage:createDrizzleBookingStorage({db:tx,now}),enabled:true,now,bridgeEvent:(...args)=>afterCommit.push(args)});
   // Match canonical calendar creation's company lock, then pin the selected
   // calendar's *current* timezone before turning a wall clock into UTC.
   // An owner edit racing this request either precedes this read or waits.
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`chatbot_booking_calendar_creation:${companyId}`},0))`);
   const calendars=await service.listCalendars(companyId);if(calendars.length!==1)return refuse(503,UNAVAILABLE);
   const calendar=calendars[0];
   const pinned=(await tx.execute<{timezone:string}>(sql`SELECT timezone FROM public.chatbot_booking_calendars WHERE company_id=${companyId}::uuid AND id=${calendar.id} FOR UPDATE`)).rows;
   if(pinned.length!==1)return refuse(503,UNAVAILABLE);
   const timezone=pinned[0].timezone,startsAt=exactWidgetWallTime(request.date,request.time,timezone);
   if(!startsAt)return refuse(400,INVALID_TIME);
   const endsAt=new Date(startsAt.getTime()+WIDGET_BOOKING_MINUTES*60000);
   const phone=request.customerPhone.trim();
   const booking=await service.book(companyId,{calendar_id:calendar.id,customer_name:request.customerName,customer_phone:phone,
    ...(request.customerEmail?{customer_email:request.customerEmail}:{}),starts_at:startsAt.toISOString(),ends_at:endsAt.toISOString(),
    metadata:{source:"widget",widgetId:b.widget_id,...(request.notes?{notes:request.notes}:{})}},
    {actor:"widget:"+hash("actor",b.widget_id).slice(0,40),idempotencyKey:"w:"+hash(request.sessionId,request.date,request.time,phone).slice(0,60)});
   // The session/widget rows are still locked. A call can nevertheless expire
   // while waiting for the canonical calendar/receipt lock. Refuse by throwing
   // inside the transaction, not by returning a failure after a new write.
   // Ledger replay returns the current canonical row, not a fresh confirmation
   // of an appointment that may since have been cancelled or moved.
   const current=(await tx.execute<{status:string;calendar_id:string;starts_ms:number;ends_ms:number}>(sql`
    SELECT status,calendar_id::text,(extract(epoch FROM starts_at)*1000)::float8 AS starts_ms,(extract(epoch FROM ends_at)*1000)::float8 AS ends_ms
    FROM public.chatbot_appointments WHERE company_id=${companyId}::uuid AND id=${booking.id} FOR SHARE`)).rows;
   if(!currentWidget(b,request,now()))throw new ChatbotError("Widget session expired",403);
   if(current.length!==1||current[0].status!=="confirmed"||current[0].calendar_id!==calendar.id||
    current[0].starts_ms!==startsAt.getTime()||current[0].ends_ms!==endsAt.getTime()){
    if(afterCommit.length)throw new ChatbotError("Widget booking changed",409);
    return refuse(409,RECONCILE);
   }
   return {ok:true,status:200,appointmentId:booking.id,companyId,startsAt:booking.startsAt,timezone,replayed:afterCommit.length===0};
  });
 }catch(error){
  if(error instanceof ChatbotError){
   if(error.message==="Widget booking changed")return refuse(409,RECONCILE);
   if(error.message==="Widget session expired")return refuse(403,UNAVAILABLE);
   if(error.message.includes("idempotency key")||error.message==="Duplicate request")return refuse(409,RECONCILE);
   if(error.message.includes("starts_at must not be in the past"))return refuse(400,"That time has already passed. Please choose a future time.");
   if(error.message.startsWith("Validation failed"))return refuse(422,"Booking details were not accepted. Please check the name, phone number, email and time.");
   if(error.status===409)return refuse(409,"That time is no longer available. No new appointment was made.");
   if(error.status===422)return refuse(422,error.message+". No new appointment was made.");
   if(error.status===404)return refuse(503,UNAVAILABLE);
  }
  throw error;
 }
 if(outcome.ok&&!outcome.replayed){
  const {companyId}=outcome;
  for(const args of afterCommit)try{(deps.bridgeEvent??emitBridgeEvent)(...args);}catch{/* committed booking remains authoritative */}
  void (deps.lead??captureLead)(companyId,"widget",{name:request.customerName,email:request.customerEmail||undefined,phone:request.customerPhone,
   message:`Booked through the website widget for ${request.date} at ${request.time}${request.notes?`: ${request.notes}`:""}`,sourceRef:outcome.appointmentId,origin:"website"}).catch(()=>undefined);
 }
 return outcome;
}
