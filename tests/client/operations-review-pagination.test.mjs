import assert from 'node:assert/strict';
import test from 'node:test';
import {pageNavigation} from '../../client/src/lib/operations-review-pagination.ts';

test('review pages remain aligned at the maximum native UI offset', () => {
 assert.deepEqual(pageNavigation(9960,true),{previous:9930,next:9990,limited:false});
 assert.deepEqual(pageNavigation(9990,true),{previous:9960,next:null,limited:true});
 assert.deepEqual(pageNavigation(9990,false),{previous:9960,next:null,limited:false});
});

test('review navigation has no phantom pages', () => {
 assert.deepEqual(pageNavigation(0,false),{previous:null,next:null,limited:false});
 assert.deepEqual(pageNavigation(0,true),{previous:null,next:30,limited:false});
 assert.deepEqual(pageNavigation(30,false),{previous:0,next:null,limited:false});
});
