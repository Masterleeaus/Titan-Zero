import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createBookingRoutesService } from '../../server/modules/chatbot/booking-routes/bookings-adapter.ts';
import { createBookingRouter } from '../../server/modules/chatbot/booking-routes/router.ts';
import { createBookingService, createMemoryBookingStorage } from '../../server/modules/chatbot/bookings/index.ts';
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const key='series-test-0001';
const body={calendarId:7,startsAt:'2027-03-22T22:00:00Z',endsAt:'2027-03-23T00:00:00Z',metadata:{customer_name:'Pat',customer_email:'pat@example.invalid'},repeatEvery:'week',repeatCount:4};
async function server() {
 const storage=createMemoryBookingStorage();
 const service=createBookingService({storage,enabled:true,now:()=>new Date('2026-12-14T00:00:00Z')});
 const cal=await service.createCalendar(A,{name:'Cleans',timezone:'Australia/Melbourne',availability:Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(d=>[d,{enabled:true,start:'00:00',end:'23:59'}]))});
 storage.calendarNumberOf=async(company,id)=>company===A&&id===cal.id?7:null;
 storage.calendarIdForNumber=async(company,number)=>company===A&&number===7?cal.id:null;
 const app=express();
 app.use('/api/chatbot/bookings',createBookingRouter({
  service:createBookingRoutesService({service,storage}),env:{ENABLE_CHATBOT_BOOKING_ROUTES:'true'},
  authenticate:(req,res,next)=>{
   if(!req.headers['x-user'])return res.status(401).end();
   req.user={id:req.headers['x-user']};res.locals.companyId=req.headers['x-company']; next();
  },
  requireRole:(...roles)=>(req,res,next)=>roles.includes(req.headers['x-role'])?next():res.status(403).end(),
  requireBookingOwnerAccess:(req,res,next)=>['admin','owner'].includes(req.headers['x-role'])?next():res.status(403).end(),
 }));
 const listener=app.listen(0,'127.0.0.1'); await once(listener,'listening');
 const call=async(method,path,{input,company=A,role='admin',idempotencyKey=key,user='staff-1'}={})=>{
  const headers={'content-type':'application/json','x-company':company,'x-role':role};
  if(user)headers['x-user']=user;
  if(idempotencyKey)headers['idempotency-key']=idempotencyKey;
  const response=await fetch('http://127.0.0.1:'+listener.address().port+'/api/chatbot/bookings'+path,{method,headers,body:input===undefined?undefined:JSON.stringify(input)});
  const text=await response.text();return {status:response.status,json:text?JSON.parse(text):null};
 };
 return {call,service,close:()=>new Promise(resolve=>listener.close(resolve))};
}
test('mounted series create/read/cancel are tenant and role scoped, use canonical booking service and exact request key',async()=>{
 const s=await server();
 try{
  assert.equal((await s.call('POST','/series',{input:body,user:''})).status,401);
  assert.equal((await s.call('POST','/series',{input:body,role:'agent'})).status,403);
  assert.equal((await s.call('POST','/series',{input:body,idempotencyKey:''})).status,400);
  for(const input of [{...body,companyId:B},{...body,repeatEvery:'four_weeks',repeatCount:15},{...body,status:'waitlisted'},{...body,holdId:'44444444-4444-4444-8444-444444444444'}]){
   assert.equal((await s.call('POST','/series',{input})).status,400);
  }
  const made=await s.call('POST','/series',{input:body});assert.equal(made.status,201);
  const {seriesId,appointments}=made.json;
  assert.equal(appointments.length,4);
  assert.ok(appointments.every(x=>x.seriesId===seriesId&&!('companyId'in x)&&!('customerEmail'in x)));
  assert.deepEqual(appointments.map(x=>x.startsAt),['2027-03-22T22:00:00.000Z','2027-03-29T22:00:00.000Z','2027-04-05T23:00:00.000Z','2027-04-12T23:00:00.000Z']);
  assert.deepEqual((await s.call('POST','/series',{input:body})).json,made.json);
  assert.equal((await s.call('POST','/series',{input:{...body,repeatCount:3}})).status,409);
  assert.equal((await s.call('GET','/series/'+seriesId,{company:B})).status,404);
  assert.equal((await s.call('GET','/series/'+seriesId,{role:'agent'})).status,403);
  assert.equal((await s.call('GET','/series/'+seriesId+'?companyId='+B)).status,400);
  const expectedVisits=appointments.slice(1).map(x=>({id:x.id,version:x.version}));
  const cancel={fromVisit:2,expectedVisits,reason:'Customer request'};
  assert.equal((await s.call('POST','/series/'+seriesId+'/cancel',{input:cancel,company:B})).status,404);
  const stale={...cancel,expectedVisits:expectedVisits.map((x,i)=>i===0?{...x,version:2}:x)};
  assert.equal((await s.call('POST','/series/'+seriesId+'/cancel',{input:stale})).status,409);
  assert.ok((await s.call('GET','/series/'+seriesId)).json.appointments.every(x=>x.status==='confirmed'));
  const cancelled=await s.call('POST','/series/'+seriesId+'/cancel',{input:cancel});
  assert.equal(cancelled.status,200);
  assert.deepEqual(cancelled.json.appointments.map(x=>x.status),['confirmed','cancelled','cancelled','cancelled']);
  assert.equal((await s.call('POST','/series/'+seriesId+'/cancel',{input:cancel})).status,409);
 }finally{await s.close();}
});
