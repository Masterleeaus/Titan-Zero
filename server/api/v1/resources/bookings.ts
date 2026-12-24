/** Internal booking reads only (#1407). Existing booking screens remain the writers.
 * Current owner/admin membership is required; no customer identity, metadata, busy
 * coordinates, holds, provider dispatch, or new public/service principal is exposed. */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { ChatbotError } from '../../../modules/chatbot/chatbot-scope.ts';
import { createBookingService } from '../../../modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { isBookingsEnabled } from '../../../modules/chatbot/bookings/flags.ts';
import { APPOINTMENT_STATUSES } from '../../../modules/chatbot/bookings/types.ts';
import { validateRangeQuery } from '../../../modules/chatbot/bookings/validation.ts';
import type { TenantQueryClient } from '../../../infrastructure/database/tenant-context.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

type StorageDb = Parameters<typeof createDrizzleBookingStorage>[0]['db'];
const canonicalUuid=uuid.transform(value=>value.toLowerCase());
const calendarId=z.object({calendarId:canonicalUuid}).strict();
const bookingId=z.object({bookingId:canonicalUuid}).strict();
const instant=z.string().datetime({offset:true});
const interval={from:instant,to:instant};
const timestamp=z.string().datetime();
const calendarRecord=z.object({id:uuid,companyId:uuid,name:z.string(),timezone:z.string()}).strict();
export const bookingRecord=z.object({id:uuid,companyId:uuid,calendarId:uuid,startsAt:timestamp,endsAt:timestamp,status:z.enum(APPOINTMENT_STATUSES),version:z.number().int().positive()}).strict();
const slot=z.object({start:timestamp,end:timestamp}).strict();
const availabilityRecord=z.object({calendarId:uuid,timezone:z.string(),durationMinutes:z.number().int(),from:timestamp,to:timestamp,slots:z.array(slot)}).strict();
const bookingColumns='id,company_id AS "companyId",calendar_id AS "calendarId",starts_at AS "startsAt",ends_at AS "endsAt",status,version';
const id=(value:unknown)=>value as string;

function available():void {
  if(!isBookingsEnabled(process.env)) throw new BusinessHttpError(503,'Bookings are not available right now.','BOOKINGS_UNAVAILABLE');
}
function verified<T>(schema:z.ZodType<T>,value:unknown):T {
  const parsed=schema.safeParse(JSON.parse(JSON.stringify(value)));
  if(!parsed.success) throw new BusinessHttpError(503,'Booking records require reconciliation.','BOOKINGS_UNAVAILABLE');
  return parsed.data;
}
async function rangeCall<T>(work:()=>Promise<T>|T):Promise<T|null>{
  try{return await work();}catch(error){
    if(!(error instanceof ChatbotError)) throw error;
    if(error.status===404)return null;
    if(error.status===503)throw new BusinessHttpError(503,'Bookings are not available right now.','BOOKINGS_UNAVAILABLE');
    // Never return caller input, raw SQL, customer identity or busy-row details in an error.
    if(error.message.startsWith('Validation failed'))throw new BusinessHttpError(400,'Check the booking range and filters.','INVALID_REQUEST');
    if(error.status===422)throw new BusinessHttpError(400,'The requested availability is not valid.','INVALID_REQUEST');
    throw error;
  }
}
function canonicalAvailability(client:TenantQueryClient){
  // Same read-only transaction boundary as tenant-availability-binding: one
  // existing tenant transaction, no nested transaction or independent commit.
  const base=drizzle(client as unknown as PoolClient);
  const db=Object.assign(Object.create(base) as object,{transaction:()=>Promise.reject(new Error('Booking reads open no nested transaction'))}) as unknown as StorageDb;
  return createBookingService({storage:createDrizzleBookingStorage({db}),enabled:true});
}

export const bookingRoutes:readonly V1Route[]=Object.freeze([
  {
    method:'get',path:'/calendars',operationId:'listCalendars',tag:'Bookings',summary:'List booking calendars (owner or admin)',
    query:listQuery,response:calendarRecord,list:true,
    run:async(db,co,input)=>{
      available(); const {limit,offset}=readPage(input.query);
      const rows=(await db.query('SELECT id,company_id AS "companyId",name,timezone FROM chatbot_booking_calendars WHERE company_id=$1 ORDER BY id LIMIT $2 OFFSET $3',[co,limit,offset])).rows;
      return pageOf(verified(z.array(calendarRecord),rows),limit,offset);
    },
  },
  {
    method:'get',path:'/calendars/:calendarId/availability',operationId:'getCalendarAvailability',tag:'Bookings',summary:'Read canonical free slots, at most 31 days (owner or admin)',
    params:calendarId,query:z.object({...interval,durationMinutes:z.string().regex(/^[1-9][0-9]{0,2}$/).optional(),serviceId:canonicalUuid.optional()}).strict(),response:availabilityRecord,
    run:async(db,co,input)=>{
      available(); const q=input.query;
      const result=await rangeCall(()=>canonicalAvailability(db).getAvailability(co,id(input.params.calendarId),{from:q.from,to:q.to,...(q.durationMinutes===undefined?{}:{duration_minutes:Number(q.durationMinutes)}),...(q.serviceId===undefined?{}:{service_id:q.serviceId})}));
      if(!result)return null;
      return verified(availabilityRecord,{calendarId:result.calendarId,timezone:result.timezone,durationMinutes:result.durationMinutes,from:result.from,to:result.to,slots:result.slots});
    },
  },
  {
    method:'get',path:'/calendars/:calendarId/bookings',operationId:'listCalendarBookings',tag:'Bookings',summary:'List minimal booking summaries overlapping a range of at most 31 days, earliest first (owner or admin)',
    params:calendarId,query:listQuery.extend(interval).strict(),response:bookingRecord,list:true,
    run:async(db,co,input)=>{
      available(); const {limit,offset}=readPage(input.query);
      const range=await rangeCall(()=>validateRangeQuery({from:input.query.from,to:input.query.to}));
      if(!range)return null;
      const cal=id(input.params.calendarId);
      const found=(await db.query('SELECT id FROM chatbot_booking_calendars WHERE company_id=$1 AND id=$2 LIMIT 1',[co,cal])).rows[0];
      if(!found)return null;
      const rows=(await db.query(`SELECT ${bookingColumns} FROM chatbot_appointments WHERE company_id=$1 AND calendar_id=$2 AND starts_at<$3 AND ends_at>$4 ORDER BY starts_at,id LIMIT $5 OFFSET $6`,[co,cal,range.to,range.from,limit,offset])).rows;
      return pageOf(verified(z.array(bookingRecord),rows),limit,offset);
    },
  },
  {
    method:'get',path:'/bookings/:bookingId',operationId:'getBooking',tag:'Bookings',summary:'Read a minimal booking summary (owner or admin)',
    params:bookingId,response:bookingRecord,
    run:async(db,co,input)=>{
      available(); const row=(await db.query(`SELECT ${bookingColumns} FROM chatbot_appointments WHERE company_id=$1 AND id=$2 LIMIT 1`,[co,id(input.params.bookingId)])).rows[0];
      return row?verified(bookingRecord,row):null;
    },
  },
]);
