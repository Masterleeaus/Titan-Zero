import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../vendor/field-rebooking/',import.meta.url));
const repo=fileURLToPath(new URL('../../',import.meta.url));
const files=['PROVENANCE-source.json','PROVENANCE-tests.json'].flatMap(name=>JSON.parse(readFileSync(join(root,name),'utf8')).files);
test('Field rebooking preserves all thirty original blobs and contracts',()=>{
 assert.equal(files.length,30);
 assert.equal(new Set(files.map(f=>f.destination)).size,30);
 assert.equal(files.filter(f=>f.destination.endsWith('.ts')).length,9);
 assert.equal(files.filter(f=>f.destination.endsWith('.schema.json')).length,9);
 assert.equal(files.filter(f=>f.destination.endsWith('.test.mjs')).length,12);
 for(const f of files){
  assert.ok(f.destination.startsWith('vendor/field-rebooking/'));
  const bytes=readFileSync(join(repo,f.destination));
  const hash=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  assert.equal(hash,f.blob,f.destination);
  if(f.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
 }
});
test('Field rebooking isolated compile and original passes 02–11',{timeout:180000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-rebooking-'));
 try{
  writeFileSync(join(tmp,'package.json'),'{"type":"module"}\n');
  mkdirSync(join(tmp,'tests'));
  const tsc=createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const sources=files.filter(f=>f.destination.endsWith('.ts')).map(f=>resolve(repo,f.destination));
  const result=spawnSync(process.execPath,[tsc,'--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--strict','--skipLibCheck','--rootDir',join(root,'src'),'--outDir',join(tmp,'compiled'),...sources],{cwd:repo,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024});
  assert.equal(result.status,0,result.error?.message||result.stdout+'\n'+result.stderr);
  const suites=files.filter(f=>/starter_rebooking_pass(?:0[2-9]|1[01])_.*\.test\.mjs$/.test(f.destination));
  assert.equal(suites.length,10);
  const paths=suites.map(f=>{
   const filename=f.destination.split('/').at(-1);
   const source=readFileSync(join(repo,f.destination),'utf8');
   const remapped=source.replace(/\.\.\/titan-workforce\/starter-agents\/rebooking\/(rebooking-[a-z-]+)\.mjs/g,'../compiled/$1.js');
   assert.notEqual(remapped,source);
   const output=join(tmp,'tests',filename);
   writeFileSync(output,remapped);
   return output;
  });
  // Upstream 01 and 12 are retained as evidence but depend on legacy routes,
  // service-booking workflows and sibling packages. Never silently fake them.
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT; // Nested node:test otherwise skips every child suite.
  const run=spawnSync(process.execPath,['--test','--test-reporter=tap',...paths],{cwd:tmp,env,encoding:'utf8',timeout:80000,maxBuffer:4*1024*1024});
  assert.equal(run.status,0,run.error?.message||run.stdout+'\n'+run.stderr);
  assert.match(run.stdout,/# tests [1-9]\d*/);
  assert.match(run.stdout,/# fail 0/);
  console.log(run.stdout.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
