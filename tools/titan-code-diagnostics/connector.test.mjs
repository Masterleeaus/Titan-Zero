import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer, ROUTE } from './server.mjs';

const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve(s.address().port)));
const close=s=>new Promise(resolve=>s.close(resolve));
test('read-only diagnostic HTTP contract, receipt validation and Git recorder',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'titan-diag-'));
 const token='c'.repeat(64),headers={Authorization:'Bearer '+token};
 const receiptPath=path.join(dir,'release.json');
 let status='degraded',side;
 const app=http.createServer((req,res)=>{
  res.writeHead(status==='unhealthy'?503:200,{'content-type':'application/json'});
  res.end(JSON.stringify({status,timestamp:new Date().toISOString(),private:'DO_NOT_EXPORT'}));
 });
 try{
  side=createServer({token,receiptPath,appPort:await listen(app)});
  const url='http://127.0.0.1:'+(await listen(side))+ROUTE;
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{headers:{Authorization:'Bearer '+'d'.repeat(64)}})).status,401);
  assert.equal((await fetch(url,{headers,method:'POST'})).status,405);
  assert.equal((await fetch(url+'?x=1',{headers})).status,404);
  const r=await fetch(url,{headers});
  assert.equal(r.headers.get('cache-control'),'no-store');
  const p=await r.json();
  assert.equal(p.health,'degraded');assert.equal(p.release,null);
  assert.equal(p.runtimeCommitVerified,false);
  assert(!JSON.stringify(p).includes('DO_NOT_EXPORT'));
  const record={schema:'titan-zero-deployment-receipt/v1',repository:'Masterleeaus/Titan-Zero',commit:'a'.repeat(40),version:'5.4.5',artifactSha256:'b'.repeat(64),recordedAt:new Date().toISOString(),extra:token};
  await fs.writeFile(receiptPath,JSON.stringify(record));
  const valid=await (await fetch(url,{headers})).json();
  assert.equal(valid.release.commit,record.commit);assert(!JSON.stringify(valid).includes(token));
  await fs.writeFile(receiptPath,JSON.stringify({...record,commit:'invalid'}));
  assert.equal((await (await fetch(url,{headers})).json()).release,null);
  status='unhealthy';
  assert.equal((await (await fetch(url,{headers})).json()).health,'unhealthy');
  const checkout=path.join(dir,'checkout');await fs.mkdir(checkout);
  const git=(...args)=>execFileSync('git',['-C',checkout,...args],{stdio:'ignore'});
  git('init');git('config','user.email','fixture@example.org');git('config','user.name','Fixture');
  await fs.writeFile(path.join(checkout,'package.json'),'{"version":"5.4.5"}');
  git('add','package.json');git('commit','-m','fixture');
  git('remote','add','origin','https://github.com/Masterleeaus/Titan-Zero.git');
  const artifact=path.join(dir,'artifact');await fs.writeFile(artifact,'fixture');
  const cli=fileURLToPath(new URL('./record-release.mjs',import.meta.url));
  execFileSync(process.execPath,[cli,checkout,artifact,receiptPath]);
  assert.equal(JSON.parse(await fs.readFile(receiptPath,'utf8')).version,'5.4.5');
  await fs.writeFile(path.join(checkout,'package.json'),'{}');
  assert.throws(()=>execFileSync(process.execPath,[cli,checkout,artifact,receiptPath],{stdio:'ignore'}));
 }finally{if(side)await close(side);await close(app);await fs.rm(dir,{recursive:true,force:true});}
});
