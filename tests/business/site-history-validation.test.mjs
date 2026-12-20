import test from 'node:test';import assert from 'node:assert/strict';
import {ids,text,paging,revision} from '../../server/modules/business/site-history/validation.mjs';
test('site IDs, bounded text, revision and pagination fail closed',()=>{assert.throws(()=>ids('account'));assert.equal(text(' note ',10),'note');assert.throws(()=>text(' ',10));assert.throws(()=>text('abc',2));assert.throws(()=>paging({limit:101}));assert.throws(()=>paging({offset:-1}));assert.throws(()=>revision('now'));assert.equal(revision('2026-12-19 06:00:00.123456+00'),'2026-12-19 06:00:00.123456+00');});
