/** Signed, bounded, read-only mapping catalogue for a paired site's explicit owner setup. */
import type { Express, RequestHandler } from 'express';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { assertCompanyId, DEFAULT_APP_ROLE } from '../database/tenant-context.ts';
import { isBookingsEnabled } from '../../modules/chatbot/bookings/flags.ts';
import { bookingConnectionAllowed } from './booking-transaction.ts';
import { lowerHeaders, signedHeaders, SITE_PATTERN, SITE_SECRET_PATTERN, SIGNATURE_WINDOW_S, verifyRequestSignature } from './contract.ts';
import type { HttpAnswer } from './service.ts';
import { createBookingService } from '../../modules/chatbot/bookings/booking-service.ts';
import { createDrizzleBookingStorage } from '../../modules/chatbot/bookings/drizzle-booking-storage.ts';
import { ChatbotError } from '../../modules/chatbot/chatbot-scope.ts';
import { isCompanyId } from '../database/tenant-context.ts';

export const TZFD_BOOKING_CATALOGUE_PATH='/api/tzfd/v1/booking-catalogue';
export const BOOKING_CATALOGUE_CONTRACT='tzfd-booking-catalogue/1';
export const TZFD_BOOKING_AVAILABILITY_PATH='/api/tzfd/v1/booking-availability';
export const BOOKING_AVAILABILITY_CONTRACT='tzfd-booking-availability/1';
const LIMIT=100;
const MAX_REPLY=65536;
const failure=(status:number,error:string):HttpAnswer=>({status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({error})});
type Dependencies={db:NodePgDatabase<Record<string,unknown>>;decrypt:(value:string)=>string;env?:Readonly<Record<string,string|undefined>>;clock?:()=>number};
type Binding={id:string;company_id:string;secret_ciphertext:string;booking_granted:boolean};
export function createBookingCatalogue({db,decrypt,env=process.env,clock=Date.now}:Dependencies, availability=false){
  const contract=availability?BOOKING_AVAILABILITY_CONTRACT:BOOKING_CATALOGUE_CONTRACT;
  const audience=availability?'supercharged.booking.availability':'supercharged.booking.catalogue';
  return async(raw:unknown,headers:Record<string,unknown>):Promise<HttpAnswer>=>{
    if(!isBookingsEnabled(env)||env.TZFD_BOOKING_ENABLED!=='true'||(env.DESK_APP_DB_ROLE??DEFAULT_APP_ROLE)!==DEFAULT_APP_ROLE)return failure(503,'unavailable');
    if(!Buffer.isBuffer(raw)||!raw.length||raw.length>1024)return failure(400,'bad_request');
    const h=lowerHeaders(headers), site=h['x-tzfd-site']??'', body=raw.toString('utf8');
    if(!SITE_PATTERN.test(site)||h['x-tzfd-contract']!==contract)return failure(401,'unauthorised');
    if(!Buffer.from(body,'utf8').equals(raw))return failure(400,'bad_request');
    try{return await db.transaction(async tx=>{
      await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
      const found=await tx.execute<Binding>(sql`SELECT id::text,company_id::text,secret_ciphertext,
        COALESCE(booking_allowed AND booking_grant_paired_at=paired_at AND paired_at IS NOT NULL,false) AS booking_granted
        FROM tzfd_site_connections WHERE site_id=${site} AND status = 'active' FOR UPDATE`);
      const binding=found.rows[0];
      if(found.rows.length!==1||!binding||binding.booking_granted!==true||
        (env.TZFD_BOOKING_CONNECTION_IDS!==undefined&&!bookingConnectionAllowed(binding.id,env)))return failure(401,'unauthorised');
      const secret=decrypt(binding.secret_ciphertext),now=Math.floor(clock()/1000);
      if(!SITE_SECRET_PATTERN.test(secret))return failure(401,'unauthorised');
      const signature=verifyRequestSignature(secret,h,body,now);
      if(!signature.ok)return failure(401,'unauthorised');
      let request:unknown;try{request=JSON.parse(body);}catch{return failure(400,'bad_request');}
      if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).length!==(availability?7:3)||
        (request as Record<string,unknown>).contract!==contract||
        (request as Record<string,unknown>).audience!==audience||
        (request as Record<string,unknown>).site!==site)return failure(400,'bad_request');
      const query=request as Record<string,unknown>;
      if(availability&&(!isCompanyId(query.calendar_id)||!isCompanyId(query.service_id)||
        typeof query.from!=='string'||typeof query.to!=='string'||
        !Number.isFinite(Date.parse(query.from))||!Number.isFinite(Date.parse(query.to))||
        Date.parse(query.to)<=Date.parse(query.from)||Date.parse(query.to)-Date.parse(query.from)>7*86400000))return failure(400,'bad_request');
      const company=assertCompanyId(binding.company_id);
      await tx.execute(sql`DELETE FROM tzfd_request_nonces WHERE site_id=${site} AND expires_at<=${new Date(now*1000)}`);
      const nonce=await tx.execute(sql`INSERT INTO tzfd_request_nonces(site_id,nonce,expires_at)
        VALUES(${site},${signature.nonce},${new Date((now+2*SIGNATURE_WINDOW_S+60)*1000)})
        ON CONFLICT (site_id, nonce) DO NOTHING RETURNING nonce`);
      if(nonce.rows.length!==1)return failure(409,'replayed');
      const role=await tx.execute(sql`SELECT rolname FROM pg_roles WHERE rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls`);
      if(role.rows.length!==1)return failure(503,'unavailable');
      await tx.execute(sql`SET LOCAL ROLE desk_app`);
      await tx.execute(sql`SELECT set_config('app.company_id',${company},true)`);
      if(availability){
        const service=createBookingService({storage:createDrizzleBookingStorage({db:tx}),enabled:true,now:()=>new Date(clock())});
        const result=await service.getAvailability(company,String(query.calendar_id),{from:query.from,to:query.to,service_id:query.service_id});
        if(result.slots.length>500)return failure(422,'availability_too_large');
        const reply=JSON.stringify({contract,site,company_uuid:company,calendar_id:result.calendarId,service_id:query.service_id,timezone:result.timezone,from:result.from,to:result.to,duration_minutes:result.durationMinutes,slots:result.slots});
        if(Buffer.byteLength(reply,'utf8')>MAX_REPLY)return failure(422,'availability_too_large');
        return {status:200,headers:signedHeaders(secret,signature.nonce,reply,Math.floor(clock()/1000),contract),body:reply};
      }
      const calendars=await tx.execute(sql`SELECT id::text,name,timezone FROM chatbot_booking_calendars
        WHERE company_id=${company}::uuid AND availability IS NOT NULL ORDER BY name,id LIMIT ${LIMIT+1}`);
      const services=await tx.execute(sql`SELECT id::text,name,duration_minutes FROM business_services
        WHERE company_id=${company}::uuid AND active ORDER BY name,id LIMIT ${LIMIT+1}`);
      if(calendars.rows.length>LIMIT||services.rows.length>LIMIT)return failure(422,'catalogue_too_large');
      const reply=JSON.stringify({contract:BOOKING_CATALOGUE_CONTRACT,site,company_uuid:company,calendars:calendars.rows,services:services.rows});
      if(Buffer.byteLength(reply,'utf8')>MAX_REPLY)return failure(422,'catalogue_too_large');
      return {status:200,headers:signedHeaders(secret,signature.nonce,reply,now,BOOKING_CATALOGUE_CONTRACT),body:reply};
    });}catch(error){if(error instanceof ChatbotError&&[400,404,422].includes(error.status))return failure(error.status,'availability_refused');return failure(503,'unavailable');}
  };
}
export function registerBookingCatalogueRoute(app:Pick<Express,'post'>,deps:Dependencies&{rateLimiter:RequestHandler}){
  const handle=createBookingCatalogue(deps);
  const availability=createBookingCatalogue(deps,true);
  app.post(TZFD_BOOKING_AVAILABILITY_PATH,deps.rateLimiter,async(req,res)=>{
    const answer=await availability((req as typeof req&{rawBody?:unknown}).rawBody,req.headers as Record<string,unknown>);
    for(const [name,value] of Object.entries(answer.headers))res.setHeader(name,value);
    res.status(answer.status).send(answer.body);
  });
  app.post(TZFD_BOOKING_CATALOGUE_PATH,deps.rateLimiter,async(req,res)=>{
    const answer=await handle((req as typeof req&{rawBody?:unknown}).rawBody,req.headers as Record<string,unknown>);
    for(const [name,value] of Object.entries(answer.headers))res.setHeader(name,value);
    res.status(answer.status).send(answer.body);
  });
}
