import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../vendor/field-kpi-cockpit/',import.meta.url));
const repo=fileURLToPath(new URL('../../',import.meta.url));
const files=['PROVENANCE-kpi.json','PROVENANCE-tests-cockpit.json'].flatMap(name=>JSON.parse(readFileSync(join(root,name),'utf8')).files);
test('KPI and cockpit package preserves 30 original blobs',()=>{
 assert.equal(files.length,30);
 assert.equal(new Set(files.map(f=>f.destination)).size,30);
 assert.equal(files.filter(f=>f.destination.endsWith('.test.mjs')).length,12);
 for(const f of files){
  assert.ok(f.destination.startsWith('vendor/field-kpi-cockpit/'));
  const bytes=readFileSync(join(repo,f.destination));
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),f.blob,f.destination);
  if(f.destination.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(bytes.toString('utf8')));
 }
});
function run(args,cwd,timeout=90000){
 const env={...process.env};
 delete env.NODE_TEST_CONTEXT;
 const argv=args[0]==='--test'?['--test','--test-reporter=tap',...args.slice(1)]:args;
 const result=spawnSync(process.execPath,argv,{cwd,env,encoding:'utf8',timeout,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,result.error?.message||result.stdout+'\n'+result.stderr);
 if(args[0]==='--test'){
  assert.match(result.stdout,/# tests [1-9]\d*/);
  assert.match(result.stdout,/# fail 0/);
 }
 return result.stdout;
}
test('eight independent original KPI suites execute with original relative imports',{timeout:120000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-kpi-'));
 try{
  writeFileSync(join(tmp,'package.json'),'{"type":"module"}\n');
  mkdirSync(join(tmp,'tests'));
  cpSync(join(root,'packages/titan-runtime'),join(tmp,'titan-runtime'),{recursive:true});
  const suites=['02_registry_contracts','03_aggregation_runtime','04_cleaning_metrics','05_trend_variance','07_evidence_drilldown','08_summary_snapshots','09_adversarial','10_certification'].map(n=>{
   const name='analytics_kpi_pass'+n+'.test.mjs';
   const out=join(tmp,'tests',name);
   writeFileSync(out,readFileSync(join(root,'tests',name)));
   return out;
  });
  const log=run(['--test',...suites],tmp,80000);
  console.log(log.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
test('original cockpit and operations health TS projections compile and both suites execute',{timeout:120000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-cockpit-'));
 try{
  writeFileSync(join(tmp,'package.json'),'{"type":"module"}\n');
  mkdirSync(join(tmp,'tests'));
  const tsc=createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const src=join(root,'packages/titan-platform/src');
  const names=['zero-cockpit','operations-health'];
  run([tsc,'--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--strict','--skipLibCheck','--rootDir',src,'--outDir',join(tmp,'.test-dist'),...names.map(n=>join(src,n+'.ts'))],repo);
  const paths=names.map(n=>{
   const name=n+'.test.mjs';
   const out=join(tmp,'tests',name);
   writeFileSync(out,readFileSync(join(root,'packages/titan-platform/tests',name)));
   return out;
  });
  const log=run(['--test',...paths],tmp,80000);
  console.log(log.split('\n').filter(line=>/^# (tests|pass|fail|skipped) /.test(line)).join('\n'));
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
// KPI pass01 needs original source-map authorities and TITAN_MERGE42_ROOT;
// pass06 needs historical contribution registry. Preserved, not silently skipped
// within an allegedly complete upstream suite run.
