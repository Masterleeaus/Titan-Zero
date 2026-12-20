import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {projectNativeRoleCoverage} from '../../server/workforce/settings/hierarchy-source/native-role-coverage.mjs';
const root=new URL('../../server/workforce/settings/hierarchy-source/',import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('SOURCE-MANIFEST.json',root),'utf8'));
test('40 donor files retain pinned Git blob identity, valid JSON and ESM syntax',()=>{
 assert.equal(manifest.files.length,40);
 const present=['contracts','decision','hierarchy','roles'].flatMap(g=>readdirSync(new URL('source/'+g+'/',root)).map(n=>g+'/'+n));
 assert.equal(present.length,40);
 for(const item of manifest.files){
  const relative=item.source.slice('packages/workforce/'.length);
  assert.ok(present.includes(relative));
  const url=new URL('source/'+relative,root),bytes=readFileSync(url);
  assert.equal(bytes.length,item.bytes);
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),item.sha);
  if(relative.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
  if(relative.endsWith('.mjs'))assert.equal(spawnSync(process.execPath,['--check',fileURLToPath(url)],{encoding:'utf8'}).status,0,relative);
 }
});
const co='11111111-1111-4111-8111-111111111111',roles=[{id:'sales-team-lead'},{id:'quote-follow-up'}];
const a={companyId:co,agentId:'a1',roleId:'sales-team-lead',status:'active'},b={companyId:co,agentId:'a2',roleId:'quote-follow-up',status:'paused'};
test('native role coverage uses active canonical agents and no assignment or authority',()=>{
 const r=projectNativeRoleCoverage(co,roles,[a,b],['quote-follow-up']);
 assert.equal(r.totalRosterInstances,2);assert.equal(r.activeRosterInstances,1);
 assert.equal(r.criticalUnstaffed,1);assert.equal(r.roleCoverage.find(x=>x.roleId==='quote-follow-up').activeCount,0);
 assert.equal(r.advisoryOnly,true);assert.equal(r.grantsAuthority,false);assert.equal(r.executionPermitted,false);
 assert.equal(r.assignmentCoverageEvaluated,false);
 const covered=projectNativeRoleCoverage(co,roles,[a,{...b,status:'active'}],['quote-follow-up']);
 assert.equal(covered.criticalUnstaffed,0);
 assert.equal(projectNativeRoleCoverage(co,roles,[a,{...a,agentId:'a3'}]).roleCoverage.find(x=>x.roleId===a.roleId).activeCount,2);
});
test('reject foreign, duplicate and malformed roster before donor projection',()=>{
 for(const row of [{...b,companyId:'other'},{...b,agentId:'a1'},{...b,roleId:'unknown'},{...b,status:'unknown'},{...b,agentId:' a2'}]){
  assert.throws(()=>projectNativeRoleCoverage(co,roles,[a,row]),TypeError);
 }
 assert.throws(()=>projectNativeRoleCoverage(co,[roles[0],roles[0]],[a]),TypeError);
 assert.throws(()=>projectNativeRoleCoverage(co,roles,[a],['unknown']),TypeError);
});
