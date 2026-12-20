import test from 'node:test';import assert from 'node:assert/strict';
import {monthRange,reportPage} from '../../server/modules/business/reporting/period.mjs';
test('month range validates real month and rollover, UTC half-open',()=>{assert.deepEqual(monthRange('2026-12'),{month:'2026-12',start:'2026-12-01T00:00:00.000Z',end:'2027-01-01T00:00:00.000Z',timezone:'UTC'});for(const v of ['2026-00','2026-13','26-12',null,'2026-1'])assert.throws(()=>monthRange(v));assert.throws(()=>reportPage({offset:-1}));assert.throws(()=>reportPage({limit:101}));});
