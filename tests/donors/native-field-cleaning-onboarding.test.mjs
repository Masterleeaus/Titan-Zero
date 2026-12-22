import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../vendor/field-cleaning-onboarding/',import.meta.url));
const repo=fileURLToPath(new URL('../../',import.meta.url));
const files=['PROVENANCE-onboarding-a.json','PROVENANCE-onboarding-b.json','PROVENANCE-cleaning-tests.json'].flatMap(name=>JSON.parse(readFileSync(join(root,name),'utf8')).files);

test('onboarding and cleaning source preserves all 44 original blobs and contracts',()=>{
 assert.equal(files.length,44);
 assert.equal(new Set(files.map(f=>f.destination)).size,44);
 for(const f of files){
  assert.ok(f.destination.startsWith('vendor/field-cleaning-onboarding/packages/'));
  const bytes=readFileSync(join(repo,f.destination));
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),f.blob,f.destination);
  if(f.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
 }
});

function run(args,cwd,timeout=90000){
 const env={...process.env};
 delete env.NODE_TEST_CONTEXT; // Nested node:test otherwise skips every child suite.
 const argv=args[0]==='--test'?['--test','--test-reporter=tap',...args.slice(1)]:args;
 const result=spawnSync(process.execPath,argv,{cwd,env,encoding:'utf8',timeout,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,result.error?.message||result.stdout+'\n'+result.stderr);
 return result.stdout;
}

test('cleaning vertical strict compile and eight applicable unmodified upstream suites',{timeout:180000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-cleaning-'));
 try{
  writeFileSync(join(tmp,'package.json'),'{"type":"module"}\n');
  mkdirSync(join(tmp,'tests'));
  const tsc=createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const src=join(root,'packages/titan-platform/src');
  const sources=files.filter(f=>f.destination.endsWith('.ts')).map(f=>resolve(repo,f.destination));
  assert.equal(sources.length,9);
  run([tsc,'--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--strict','--skipLibCheck','--rootDir',src,'--outDir',join(tmp,'.cleaning-test-dist'),...sources],repo);
  const paths=[2,3,5,6,7,8,9,10].map(n=>{
   const filename='cleaning-vertical-pass'+String(n).padStart(2,'0')+'.test.mjs';
   const output=join(tmp,'tests',filename);
   writeFileSync(output,readFileSync(join(root,'packages/titan-platform/tests',filename)));
   return output;
  });
  const log=run(['--test',...paths],tmp,80000);
  assert.match(log,/# tests [1-9]\d*/);
 assert.match(log,/# fail 0/);
  console.log(log.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});

test('original commissioning intent and verified commissioning lifecycle tests run unchanged',{timeout:60000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-commissioning-'));
 try{
  // Resolve the actual original company-context dependency already retained in
  // Titan Zero. The temporary package alias is test-only, not a storage shim.
  const bytes=readFileSync(join(repo,'_TITAN_HANDOFF/PASS11_GITHUB_DONORS/SOURCE_DONORS/GITHUB/packages/storage/src/company-context.mjs'));
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),'fc834db03d20f5e992a2af6ecd21fc00dfb27f5b');
  const storage=join(tmp,'node_modules/@titan-zero/storage');
  mkdirSync(storage,{recursive:true});
  writeFileSync(join(storage,'package.json'),JSON.stringify({name:'@titan-zero/storage',type:'module',exports:{'./company-context':'./company-context.mjs'}}));
  writeFileSync(join(storage,'company-context.mjs'),bytes);
  cpSync(join(root,'packages/onboarding'),join(tmp,'packages/onboarding'),{recursive:true});
  cpSync(join(root,'packages/tools'),join(tmp,'packages/tools'),{recursive:true});
  const log=run(['--test',join(tmp,'packages/onboarding/runtime/commissioning-intent.test.mjs'),join(tmp,'packages/onboarding/runtime/company-context.test.mjs'),join(tmp,'packages/onboarding/runtime/company-isolation.test.mjs'),join(tmp,'packages/tools/business-commissioning-lifecycle.test.mjs')],tmp,50000);
  assert.match(log,/# tests [1-9]\d*/);
  assert.match(log,/# fail 0/);
  console.log(log.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
// Remaining three upstream suites require the broader historical storage/settings
// or bundle/route evidence: import-graph and cleaning 01/04. No fake dependencies.
