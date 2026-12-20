import test from 'node:test';import assert from 'node:assert/strict';
import {observationInput,addObservation} from '../../server/modules/business/site-history/observation-store.mjs';
const co='11111111-1111-4111-8111-111111111111',pid='22222222-2222-4222-8222-222222222222',id='33333333-3333-4333-8333-333333333333';
test('note and condition inputs are distinct and bounded',()=>{assert.deepEqual(observationInput({kind:'note',body:' test ',pinned:true}),{kind:'note',body:'test',visitId:null,area:null,condition:null,pinned:true});assert.throws(()=>observationInput({kind:'condition',area:'Bath',condition:'good',body:'test',pinned:true}));assert.throws(()=>observationInput({kind:'note',body:'test',pinned:false,condition:'good'}));});
test('missing parent refuses observation writes',async()=>{let calls=0;assert.equal(await addObservation({query:async()=>{calls++;return {rows:[]};}},co,pid,'actor',{id,kind:'note',body:'test',pinned:false}),null);assert.equal(calls,1);});
