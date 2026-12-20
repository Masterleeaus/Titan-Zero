import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

// Preserve upstream blobs. This isolated compilation/test lane is not mounted
// application acceptance: upstream TS suppressions remain explicitly visible.
const root=fileURLToPath(new URL('../../vendor/field-native-planning/',import.meta.url));
const repo=fileURLToPath(new URL('../../',import.meta.url));
const manifests=['PROVENANCE-customer-care.json','PROVENANCE-scheduling-sales.json','PROVENANCE-booking.json','PROVENANCE-jobs.json','PROVENANCE-reception-workflow.json','PROVENANCE-contracts.json'];
const testNames=['customer-care','scheduling','sales','booking','jobs','reception','workflow','governance','contracts'];
const files=manifests.flatMap(name=>JSON.parse(readFileSync(join(root,name),'utf8')).files);

test('native Field bulk intake preserves all original blob identities and schema evidence',()=>{
 assert.equal(files.length,86);
 assert.equal(new Set(files.map(f=>f.destination)).size,86);
 assert.equal(files.filter(f=>f.destination.endsWith('.ts')).length,60);
 assert.equal(files.filter(f=>f.destination.endsWith('.json')).length,17);
 assert.equal(files.filter(f=>f.destination.endsWith('.test.mjs')).length,9);
 for(const file of files){
  assert.ok(file.destination.startsWith('vendor/field-native-planning/'));
  const bytes=readFileSync(join(repo,file.destination));
  const hash=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  assert.equal(hash,file.blob,file.destination);
  if(file.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
 }
});

test('six-agent Field planning package compiles and original nine upstream suites run',{timeout:180000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-planners-'));
 try {
  writeFileSync(join(tmp,'package.json'),'{"type":"module"}\n');
  mkdirSync(join(tmp,'tests'));
  const require=createRequire(import.meta.url);
  const tsc=require.resolve('typescript/bin/tsc');
  const sources=files.filter(f=>f.destination.endsWith('.ts')).map(f=>resolve(repo,f.destination));
  const args=[tsc,'--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--strict','--skipLibCheck','--rootDir',join(root,'src'),'--outDir',join(tmp,'.test-dist'),...sources];
  const compile=spawnSync(process.execPath,args,{cwd:repo,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024});
  assert.equal(compile.status,0,compile.error?.message||compile.stdout+'\n'+compile.stderr);
  const paths=testNames.map(name=>{
   const file='workforce-native-'+name+'.test.mjs';
   const input=readFileSync(join(root,'upstream-tests',file));
   const out=join(tmp,'tests',file);
   writeFileSync(out,input);
   return out;
  });
  // Original index is now present; no test source rewrites.
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT; // Nested node:test otherwise skips every child suite.
  const run=spawnSync(process.execPath,['--test','--test-reporter=tap',...paths],{cwd:tmp,env,encoding:'utf8',timeout:80000,maxBuffer:4*1024*1024});
  assert.equal(run.status,0,run.error?.message||run.stdout+'\n'+run.stderr);
  assert.match(run.stdout,/# tests [1-9]\d*/);
  assert.match(run.stdout,/# fail 0/);
  console.log(run.stdout.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
