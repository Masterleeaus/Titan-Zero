// Real internal session/tenant route mount on an isolated disposable PostgreSQL database.
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { A,B,startApiV1 } from './api-v1-fixture.mjs';
const {db,call,owner,admin,member,other,close}=await startApiV1({bookingReads:true});
const cal=n=>`aaaaaaaa-aaaa-4aaa-8aaa-${n.toString(16).padStart(12,'0')}`;
const booking=n=>`bbbbbbbb-bbbb-4bbb-8bbb-${n.toString(16).padStart(12,'0')}`;
const hold='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const hour=3600000,base=Math.ceil(Date.now()/hour)*hour+7*24*hour;
const at=h=>new Date(base+h*hour).toISOString();
const interval=`from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(6))}`;
const allDay=Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(day=>[day,{enabled:true,start:'00:00',end:'23:59'}]));
const ok=(response)=>{assert.equal(response.status,200,JSON.stringify(response.body));return response.body;};
const refused=(response,status,code)=>{assert.equal(response.status,status,JSON.stringify(response.body));if(code)assert.equal(response.body.code,code);};
const counts=async()=>Object.fromEntries(await Promise.all(['chatbot_appointments','chatbot_booking_calendars','chatbot_booking_holds','chatbot_booking_requests','audit_logs'].map(async table=>[table,(await db.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n])));
const calendarKeys=['companyId','id','name','timezone'];
const bookingKeys=['calendarId','companyId','endsAt','id','startsAt','status','version'];
try{
 const endpoints=['/calendars',`/calendars/${cal(1)}/availability?${interval}`,`/calendars/${cal(1)}/bookings?${interval}`,`/bookings/${booking(1)}`];
 delete process.env.CHATBOT_BOOKINGS_ENABLED;
 for(const path of endpoints)refused(await call('GET',path,owner),503,'BOOKINGS_UNAVAILABLE');
 process.env.CHATBOT_BOOKINGS_ENABLED='true';
 // Insert out of order to exercise actual stable SQL order and page boundaries.
 for(let n=105;n>=1;n--)await db.query('INSERT INTO chatbot_booking_calendars(id,company_id,name,timezone,availability) VALUES($1,$2,$3,\'UTC\',$4)',[cal(n),A,`Synthetic A ${n}`,JSON.stringify(allDay)]);
 await db.query('INSERT INTO chatbot_booking_calendars(id,company_id,name,timezone,availability) VALUES($1,$2,\'Synthetic B\',\'UTC\',$3)',[cal(1000),B,JSON.stringify(allDay)]);
 for(let n=105;n>=1;n--)await db.query(`INSERT INTO chatbot_appointments(id,company_id,calendar_id,customer_name,customer_email,customer_phone,metadata,starts_at,ends_at,status) VALUES($1,$2,$3,'Private synthetic customer','private@example.invalid','+61400000000','{"private":"secret synthetic marker"}',$4,$5,$6)`,[booking(n),A,cal(1),at(n===105?4:1),at(n===105?5:2),n===1?'confirmed':'waitlisted']);
 await db.query(`INSERT INTO chatbot_appointments(id,company_id,calendar_id,customer_name,customer_email,starts_at,ends_at,status) VALUES($1,$2,$3,'Foreign synthetic','b@example.invalid',$4,$5,'waitlisted')`,[booking(1000),B,cal(1000),at(1),at(2)]);
 // A live temporary reservation is busy in the canonical calculation but neither
 // its identity nor its busy coordinates may cross this response boundary.
 await db.query('INSERT INTO chatbot_booking_holds(id,company_id,calendar_id,starts_at,ends_at,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval \'10 minutes\')',[hold,A,cal(1),at(3),at(4)]);
 const service='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 await db.query("INSERT INTO business_services(id,company_id,name,pricing_mode,rate_cents,currency,duration_minutes,active) VALUES($1,$2,'Synthetic fixed service','fixed',1000,'AUD',60,true)",[service,A]);
 const before=await counts();
 const expired=jwt.sign({userId:'a-owner',role:'admin',companyId:A},process.env.JWT_SECRET,{expiresIn:-60});
 for(const path of endpoints){
  refused(await call('GET',path),401);
  refused(await call('GET',path,null,undefined,{cookie:`refresh_token=${owner}`}),401);
  refused(await call('GET',path,expired),403);
  refused(await call('GET',path,member),403);
 }
 // Owner and admin have equivalent minimal reads. Foreign company has only its own records.
 const page=ok(await call('GET','/calendars?limit=100',owner));
 assert.equal(page.data.length,100);assert.deepEqual(page.data.map(x=>x.id),Array.from({length:100},(_,i)=>cal(i+1)));
 assert.ok(page.nextCursor);for(const row of page.data)assert.deepEqual(Object.keys(row).sort(),calendarKeys);
 const tail=ok(await call('GET',`/calendars?limit=100&cursor=${page.nextCursor}`,admin));
 assert.deepEqual(tail.data.map(x=>x.id),Array.from({length:5},(_,i)=>cal(i+101)));assert.equal(tail.nextCursor,null);
 assert.deepEqual(ok(await call('GET','/calendars',other)).data.map(x=>x.id),[cal(1000)]);
 const booked=ok(await call('GET',`/calendars/${cal(1).toUpperCase()}/bookings?${interval}&limit=100`,admin));
 assert.equal(booked.data.length,100);assert.deepEqual(booked.data.map(x=>x.id),Array.from({length:100},(_,i)=>booking(i+1)));
 for(const row of booked.data)assert.deepEqual(Object.keys(row).sort(),bookingKeys);
 const remainder=ok(await call('GET',`/calendars/${cal(1)}/bookings?${interval}&limit=100&cursor=${booked.nextCursor}`,owner));
 assert.deepEqual(remainder.data.map(x=>x.id),Array.from({length:5},(_,i)=>booking(i+101)));assert.equal(remainder.nextCursor,null);
 assert.deepEqual(ok(await call('GET',`/bookings/${booking(1).toUpperCase()}`,owner)).data,booked.data[0]);
 assert.deepEqual(ok(await call('GET',`/bookings/${booking(1)}`,admin)).data,booked.data[0]);
 refused(await call('GET',`/bookings/${booking(1)}`,other),404);
 refused(await call('GET',`/calendars/${cal(1)}/bookings?${interval}`,other),404);
 refused(await call('GET',`/calendars/${cal(1)}/availability?${interval}`,other),404);
 assert.deepEqual(ok(await call('GET',`/calendars/${cal(1000)}/bookings?${interval}`,other)).data.map(x=>x.id),[booking(1000)]);
 // Foreign cursor cannot change tenant selection, even when pasted into another calendar list.
 assert.deepEqual(ok(await call('GET',`/calendars/${cal(1000)}/bookings?${interval}&limit=100&cursor=${booked.nextCursor}`,other)).data,[]);
 const free=ok(await call('GET',`/calendars/${cal(1)}/availability?${interval}&durationMinutes=60`,admin)).data;
 assert.deepEqual(Object.keys(free).sort(),['calendarId','durationMinutes','from','slots','timezone','to']);assert.ok(free.slots.length>0);
 assert.ok(free.slots.every(s=>Object.keys(s).sort().join(',')==='end,start'&&!(s.start<at(2)&&s.end>at(1))&&!(s.start<at(4)&&s.end>at(3))));
 const byService=ok(await call('GET',`/calendars/${cal(1)}/availability?${interval}&serviceId=${service.toUpperCase()}`,owner)).data;
 assert.deepEqual(byService,free);
 refused(await call('GET',`/calendars/${cal(1)}/availability?${interval}&serviceId=${service}&durationMinutes=30`,owner),400,'INVALID_REQUEST');
 refused(await call('GET',`/calendars/${cal(1000)}/availability?${interval}&serviceId=${service}`,other),404);
 refused(await call('GET',`/calendars/${cal(1)}/availability?${interval}&staffUserId=a-member`,owner),400,'INVALID_REQUEST');
 refused(await call('GET',`/calendars/${cal(1)}/availability?${interval}&companyId=${B}`,owner),400,'INVALID_REQUEST');
 refused(await call('GET',`/calendars/${cal(1)}/bookings?${interval}&limit=101`,owner),400,'INVALID_REQUEST');
 refused(await call('GET',`/calendars/${cal(1)}/bookings?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(32*24))}`,owner),400,'INVALID_REQUEST');
 refused(await call('GET',`/calendars/${cal(1)}/bookings?${interval}&cursor=x`,owner),400,'INVALID_CURSOR');
 // The keyed write routes (api-v1-booking-writes-scenario) refuse an unkeyed request before touching any table.
 for(const [method,path] of [['POST','/bookings'],['PATCH',`/bookings/${booking(1)}/time`],['POST',`/bookings/${booking(1)}/cancel`]])refused(await call(method,path,owner,{}),400,'IDEMPOTENCY_KEY_REQUIRED');
 await db.query("DELETE FROM user_company_memberships WHERE company_id=$1 AND user_id='a-admin'",[A]);
 for(const path of endpoints)refused(await call('GET',path,admin),403);
 assert.deepEqual(await counts(),before,'reads and refused writes never mutate booking/audit tables');
 console.log('API_V1_BOOKING_READS_OK');
}finally{await close();}
