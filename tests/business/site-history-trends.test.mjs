import test from 'node:test';import assert from 'node:assert/strict';
import {projectConditions} from '../../server/modules/business/site-history/condition-trends.mjs';
const co='11111111-1111-4111-8111-111111111111',pid='22222222-2222-4222-8222-222222222222',r={companyId:co,propertyId:pid,area:'Kitchen',trend:[{condition:'poor'}]};
test('trend rejects duplicate areas, unknown conditions and foreign property',()=>{assert.equal(projectConditions([r],co,pid).length,1);assert.throws(()=>projectConditions([r,{...r,area:'kitchen'}],co,pid));assert.throws(()=>projectConditions([{...r,propertyId:co}],co,pid));assert.throws(()=>projectConditions([{...r,trend:[{condition:'bad'}]}],co,pid));});
