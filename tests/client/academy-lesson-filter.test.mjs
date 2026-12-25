import test from 'node:test';
import assert from 'node:assert/strict';
import {filterAcademyLessonTitles} from '../../client/src/lib/academy-lesson-filter.ts';

const rows=Object.freeze([Object.freeze({id:'a',title:'Synthetic Café floor',moduleTitle:'Equipment'}),Object.freeze({id:'b',title:'Window cleaning',moduleTitle:'Exterior Access'}),Object.freeze({id:'c',title:'Procedure overview',moduleTitle:null}),Object.freeze({id:'d',title:'Floor care',moduleTitle:'Synthetic equipment'})]);
const ids=q=>filterAcademyLessonTitles(rows,q).map(r=>r.id);
test('local title and module terms preserve source order and ignore case and accents',()=>{
 assert.deepEqual(ids(''),['a','b','c','d']);
 assert.deepEqual(ids('   '),['a','b','c','d']);
 assert.deepEqual(ids('CAFE  equipment'),['a']);
 assert.deepEqual(ids('ÉQUIPMENT floor'),['a','d']);
 assert.deepEqual(ids('access WINDOW'),['b']);
 assert.deepEqual(ids('procedure'),['c']);
});
test('unmatched or literal user search and bounded input never change source lessons',()=>{
 assert.deepEqual(ids('unknown'),[]);
 assert.deepEqual(ids('.*'),[]);
 assert.deepEqual(ids('floor access'),[]);
 assert.deepEqual(ids('x'.repeat(121)),[]);
 assert.deepEqual(rows.map(r=>r.id),['a','b','c','d']);
 assert.equal(filterAcademyLessonTitles(rows,'floor')[0],rows[0]);
});
