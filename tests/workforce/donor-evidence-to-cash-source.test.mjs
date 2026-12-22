import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=new URL('../../server/workforce/settings/starter-evidence-to-cash-source/',import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('SOURCE-MANIFEST.json',root),'utf8'));
test('starter evidence-to-cash donor source has the full pinned original blob set',()=>{
 assert.equal(manifest.files.length,54);
 assert.equal(new Set(manifest.files.map(f=>f.destination)).size,54);
 let bytes=0;
 for(const f of manifest.files){
  const data=readFileSync(new URL(f.destination,root));
  const hash=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
  assert.equal(hash,f.gitBlob,f.source);
  assert.equal(data.length,f.bytes,f.source);
  bytes+=data.length;
  if(f.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(data.toString('utf8')),f.source);
 }
 assert.equal(bytes,227628);
});
test('run the 12 preserved upstream invoicing test suites',()=>{
 const paths=manifest.files.filter(f=>f.disposition==='original-test').map(f=>fileURLToPath(new URL(f.destination,root)));
 assert.equal(paths.length,12);
 const result=spawnSync(process.execPath,['--test',...paths],{encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,(result.error?.message??'')+'\n'+result.stdout+'\n'+result.stderr);
});
