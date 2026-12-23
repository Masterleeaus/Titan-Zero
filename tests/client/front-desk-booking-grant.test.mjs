import test from "node:test";
import assert from "node:assert/strict";
import {verifyBookingGrant,verifyBookingGrantSave} from "../../client/src/lib/front-desk-booking-grant.ts";
const companyId="11111111-1111-4111-8111-111111111111",connectionId="22222222-2222-4222-8222-222222222222";
const pairedAt="2026-12-23T00:00:00.000Z",revision="1797984000.000000:none";
const actorId="synthetic-owner";
const first={allowed:false,revision,pairedAt,companyId,connectionId,actorId};
test("grant response binds exact company, site connection and current pairing",()=>{
 assert.deepEqual(verifyBookingGrant(first,companyId,connectionId,pairedAt,actorId),first);
 for(const patch of [{companyId:connectionId},{connectionId:companyId},{pairedAt:"2026-12-24T00:00:00.000Z"},{revision:"invalid"},{allowed:1},{actorId:"other-owner"}])
   assert.throws(()=>verifyBookingGrant({...first,...patch},companyId,connectionId,pairedAt,actorId));
});
test("saved receipt must exactly acknowledge desired permission and a new revision of same pairing",()=>{
 const change={allowed:true,revision};
 const saved={...first,allowed:true,revision:"1797984000.000000:1797984001.000000"};
 assert.deepEqual(verifyBookingGrantSave(saved,first,change),saved);
 for(const patch of [{allowed:false},{revision},{revision:"1797984002.000000:1797984003.000000"},{connectionId:companyId},{companyId:connectionId},{actorId:"other-owner"}])
   assert.throws(()=>verifyBookingGrantSave({...saved,...patch},first,change));
 assert.throws(()=>verifyBookingGrantSave(saved,first,{...change,revision:"123:none"}));
 assert.deepEqual(verifyBookingGrantSave(first,first,{allowed:false,revision}),first);
 assert.throws(()=>verifyBookingGrantSave({...saved,allowed:false,revision},saved,{allowed:false,revision:saved.revision}));
 assert.throws(()=>verifyBookingGrantSave({...saved,allowed:false,revision:"1797984000.000000:1797984000.999999"},saved,{allowed:false,revision:saved.revision}));
});
