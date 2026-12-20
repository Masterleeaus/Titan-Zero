import test from 'node:test';import assert from 'node:assert/strict';
import {property,page,linkedVisit} from '../../server/modules/business/site-history/scope.mjs';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333';
test('parent and rows use exact company and property',async()=>{await assert.rejects(property({query:async()=>({rows:[{id:b,companyId:c,clientId:a}]})},a,b));const row={id:c,companyId:a,propertyId:b};assert.equal(page([row],a,b,{}).rows.length,1);assert.throws(()=>page([row,row],a,b,{}));assert.throws(()=>page([{...row,propertyId:c}],a,b,{}));});
test('linked visit query matches job and property inside company',async()=>{assert.equal(await linkedVisit({query:async(sql,args)=>{assert.match(sql,/j.company_id=v.company_id/);assert.deepEqual(args,[a,b,c]);return {rows:[]};}},a,b,c),false);});
