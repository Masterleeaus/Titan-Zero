import test from 'node:test';import assert from 'node:assert/strict';
import {financialProjection} from '../../server/modules/business/reporting/financial-projection.mjs';
const i=(currency='AUD',status='partial')=>({currency,status,count:'1',invalidCount:'0',subtotalCents:'100',totalCents:'110',paidCents:'10'});
const p={currency:'AUD',count:'1',invalidCount:'0',amountCents:'10'};
const a={currency:'AUD',bucket:'1_30',count:'1',invalidCount:'0',balanceCents:'100'};
test('currency separation and non-issued exclusions',()=>{const r=financialProjection([i(),i('USD','paid'),i('AUD','void')],[p],[a]);assert.equal(r.length,2);assert.equal(r[0].issuedCount,1);assert.equal(r[0].issuedGrossCents,110);assert.equal(r[0].recordedReceiptGrossCents,10);assert.equal(r[0].outstandingGrossCents,100);assert.equal(r[1].issuedGrossCents,110);});
test('inconsistent evidence withholds only affected totals',()=>{const [r]=financialProjection([{...i(),invalidCount:'1'}],[{...p,invalidCount:'1'}],[{...a,invalidCount:'1'}]);assert.equal(r.issuedGrossCents,null);assert.equal(r.recordedReceiptGrossCents,null);assert.equal(r.outstandingGrossCents,null);assert.equal(r.issuedCount,1);});
test('malformed and duplicate aggregate rejected',()=>{assert.throws(()=>financialProjection([i(),i()],[],[]));assert.throws(()=>financialProjection([{...i(),count:'9007199254740992'}],[],[]));assert.throws(()=>financialProjection([],[],[{...a,bucket:'bogus'}]));});
