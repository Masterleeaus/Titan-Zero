// Local synthetic memory service + SQL-renderer only; mounted disposable PostgreSQL race lives in the separate integration suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PgDialect} from 'drizzle-orm/pg-core';
import {createBookingService} from '../../server/modules/chatbot/bookings/booking-service.ts';
import {createMemoryBookingStorage} from '../../server/modules/chatbot/bookings/booking-storage.ts';
import {createDrizzleBookingStorage} from '../../server/modules/chatbot/bookings/drizzle-booking-storage.ts';
const CO_A='11111111-1111-4111-8111-111111111111',CO_B='22222222-2222-4222-8222-222222222222',HOURLY='33333333-3333-4333-8333-333333333333';
const now=new Date('2027-02-01T00:00:00Z'),t1='2027-02-02T10:00:00Z',t3='2027-02-02T15:00:00Z';
const hours=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d=>[d,{enabled:true,start:'00:00',end:'23:59'}]));
const initial={id:HOURLY,companyId:CO_A,pricingMode:'hourly',rateCents:9000,currency:'AUD',durationMinutes:60,active:true,version:4};
const calendar=service=>service.createCalendar(CO_A,{name:'Synthetic',timezone:'UTC',availability:hours,buffer_minutes:0});
const body=(cal,start,minutes,extra={})=>({calendar_id:cal,service_id:HOURLY,customer_name:'Synthetic fixture',customer_email:'fixture@example.invalid',starts_at:new Date(start).toISOString(),ends_at:new Date(Date.parse(start)+minutes*60000).toISOString(),...extra});
const refuses=(p,status,pattern)=>assert.rejects(p,e=>e.status===status&&(!pattern||pattern.test(e.message)));

test('only new signed fixed-slot requests require current duration; committed receipt and native variable hourly unchanged',async()=>{
 const storage=createMemoryBookingStorage({services:[initial]});let row={...initial},reads=0,writes=0,events=0;
 const oldFind=storage.findService.bind(storage),oldInsert=storage.insertAppointment.bind(storage);
 storage.findService=async(co,id)=>{if(co===CO_A&&id===HOURLY){reads++;return {...row};}return oldFind(co,id);};
 storage.insertAppointment=async(...args)=>{writes++;return oldInsert(...args);};
 const exact=createBookingService({storage,enabled:true,now:()=>now,requireExactCatalogueDuration:true,bridgeEvent:()=>{events++;}});
 const ordinary=createBookingService({storage,enabled:true,now:()=>now,bridgeEvent:()=>{}});
 const cal=await calendar(exact),p=body(cal.id,t1,60),key={actor:'frontdesk:synthetic',idempotencyKey:'same-key-123'};
 const first=await exact.book(CO_A,p,key);assert.equal(first.priceCents,9000);assert.equal(first.serviceVersion,4);
 row={...row,durationMinutes:90,rateCents:15000,version:5};
 const before=reads;assert.deepEqual(await exact.book(CO_A,p,key),first);assert.equal(reads,before);assert.equal(writes,1);assert.equal(events,1);
 await refuses(exact.book(CO_A,{...p,customer_name:'changed'},key),409);assert.equal(reads,before);
 await refuses(exact.book(CO_A,body(cal.id,t3,60),{...key,idempotencyKey:'new-key-123'}),422,/duration/);assert.equal(writes,1);assert.equal(events,1);
 const fresh=await exact.book(CO_A,body(cal.id,t3,90),{...key,idempotencyKey:'fresh-key-123'});assert.equal(fresh.priceCents,22500);assert.equal(fresh.serviceVersion,5);assert.equal(events,2);
 const otherCal=await calendar(ordinary),native=await ordinary.book(CO_A,body(otherCal.id,t1,60));assert.equal(native.priceCents,15000);assert.equal(native.serviceVersion,5);
 const missing={...body(otherCal.id,t3,90)};delete missing.service_id;await refuses(exact.book(CO_A,missing,{...key,idempotencyKey:'missing-service-123'}),422,/Service required/);
});
test('only opted-in storage renders scoped same-row catalogue SHARE read',async()=>{
 const dialect=new PgDialect(),calls=[];const fake={execute:async query=>{calls.push(dialect.sqlToQuery(query));return {rows:[{id:HOURLY,company_id:CO_A,pricing_mode:'hourly',rate_cents:15000,currency:'AUD',duration_minutes:90,active:true,version:5}]};}};
 const locked=createDrizzleBookingStorage({db:fake,lockCatalogueForTransaction:true});const row=await locked.findService(CO_A,HOURLY);assert.deepEqual([row.durationMinutes,row.rateCents,row.version],[90,15000,5]);assert.equal(calls.length,1);assert.match(calls[0].sql,/select id::text as id, company_id::text as company_id, pricing_mode, rate_cents, currency, duration_minutes, active, version[\s\S]*where company_id = \$1::uuid and id = \$2::uuid limit 1\s+for share/i);assert.deepEqual(calls[0].params,[CO_A,HOURLY]);
 await createDrizzleBookingStorage({db:fake}).findService(CO_B,HOURLY);assert.doesNotMatch(calls[1].sql,/for share/i);assert.deepEqual(calls[1].params,[CO_B,HOURLY]);
});
test('signed outer transaction opts into both constraints only within its tenant scope',()=>{
 const source=readFileSync(new URL('../../server/infrastructure/front-desk/booking-transaction.ts',import.meta.url),'utf8');
 assert.ok(source.indexOf('SET LOCAL ROLE desk_app')<source.indexOf('lockCatalogueForTransaction: true'));
 assert.ok(source.indexOf("set_config('app.company_id'")<source.indexOf('lockCatalogueForTransaction: true'));
 assert.match(source,/createDrizzleBookingStorage\(\{ db: tx, lockCatalogueForTransaction: true \}\),\s+requireExactCatalogueDuration: true/);
});
