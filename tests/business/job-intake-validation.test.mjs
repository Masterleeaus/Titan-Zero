import test from 'node:test';import assert from 'node:assert/strict';import {ids,integer,text,keys} from '../../server/modules/business/job-intake/validation.mjs';
test('strict scope, values and keys',()=>{assert.throws(()=>ids('legacy'));assert.throws(()=>integer(1.5,0,10));assert.throws(()=>text(' ',10));assert.throws(()=>keys({a:1,b:2},['a']));assert.equal(text(' Clean ',10),'Clean');});
