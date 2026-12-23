import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createServer, ROUTE } from './server.mjs';

const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve(s.address().port)));
const close=s=>new Promise(resolve=>s.close(resolve));
test('read-only diagnostic HTTP contract, receipt validation and Git recorder',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'titan-diag-'));
 const token='c'.repeat(64),headers={Authorization:'Bearer '+token};
 const receiptPath=path.join(dir,'release.json');
 let status='degraded',side,appHits=0;
 const app=http.createServer((req,res)=>{
  appHits++;res.writeHead(status==='unhealthy'?503:200,{'content-type':'application/json'});
  res.end(JSON.stringify({status,timestamp:new Date().toISOString(),private:'DO_NOT_EXPORT'}));
 });
 try{
  side=createServer({token,receiptPath,appPort:await listen(app)});
  const url='http://127.0.0.1:'+(await listen(side))+ROUTE;
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{headers:{Authorization:'Bearer '+'d'.repeat(64)}})).status,401);
  assert.equal((await fetch(url,{headers,method:'POST'})).status,405);
  assert.equal((await fetch(url+'?x=1',{headers})).status,404);
  assert.equal(appHits,0,'denied methods, routes and auth never probe the app');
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
  const symlink=path.join(dir,'actual-receipt.json'); await fs.rename(receiptPath,symlink); await fs.symlink(symlink,receiptPath);
  assert.equal((await (await fetch(url,{headers})).json()).release,null,'symlink receipt is not served');
  await fs.unlink(receiptPath);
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
  git('update-index','--assume-unchanged','package.json');
  assert.throws(()=>execFileSync(process.execPath,[cli,checkout,artifact,receiptPath],{stdio:'ignore'}), 'assume-unchanged cannot conceal tracked file change');
 }finally{if(side)await close(side);await close(app);await fs.rm(dir,{recursive:true,force:true});}
});

test('the actual sidecar health probe is direct loopback even with Node environment proxy enabled', async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'titan-diag-proxy-'));
 let proxyHits=0,appHits=0;
 const proxy=http.createServer((_req,res)=>{proxyHits++;res.writeHead(403);res.end();});
 proxy.on('connect',(_req,socket)=>{proxyHits++;socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');});
 const app=http.createServer((req,res)=>{appHits++;assert.equal(req.url,'/health/detailed');res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'healthy',timestamp:new Date().toISOString()}));});
 try{
  const proxyUrl='http://127.0.0.1:'+(await listen(proxy));const appPort=await listen(app);
  const moduleUrl=new URL('./server.mjs',import.meta.url).href;
  const code=`
    import http from 'node:http';
    import assert from 'node:assert/strict';
    import {createServer,ROUTE} from ${JSON.stringify(moduleUrl)};
    const token='e'.repeat(64);
    const s=createServer({token,receiptPath:${JSON.stringify(path.join(dir,'none'))},appPort:${appPort}});
    await new Promise(r=>s.listen(0,'127.0.0.1',r));
    const response=await new Promise((resolve,reject)=>http.get({hostname:'127.0.0.1',port:s.address().port,path:ROUTE,agent:new http.Agent(),headers:{Authorization:'Bearer '+token}},r=>{const parts=[];r.on('data',x=>parts.push(x));r.on('end',()=>resolve(JSON.parse(Buffer.concat(parts))));}).on('error',reject));
    assert.equal(response.health,'healthy');await new Promise(r=>s.close(r));
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',code],{env:{...process.env,NODE_USE_ENV_PROXY:'1',HTTP_PROXY:proxyUrl,http_proxy:proxyUrl,HTTPS_PROXY:'',https_proxy:'',NO_PROXY:'',no_proxy:''},stdio:'ignore'});
  const timeout=setTimeout(()=>child.kill(),8000);
  try{const [status]=await once(child,'exit');assert.equal(status,0);}finally{clearTimeout(timeout);}
  assert.equal(appHits,1);assert.equal(proxyHits,0);
 }finally{await close(proxy);await close(app);await fs.rm(dir,{recursive:true,force:true});}
});

test('redirects and oversized health output never become deployment evidence', async()=>{
 let sinkHits=0,side,mode='redirect';
 const sink=http.createServer((_req,res)=>{sinkHits++;res.end();});
 const sinkPort=await listen(sink);
 const app=http.createServer((_req,res)=>{
  if(mode==='redirect'){res.writeHead(302,{'content-type':'application/json',Location:'http://127.0.0.1:'+sinkPort+'/private'});res.end('{}');return;}
  if(mode==='oversized'){res.writeHead(200,{'content-type':'application/json'});res.write(' '.repeat(5000));res.end(JSON.stringify({status:'healthy',timestamp:new Date().toISOString()}));return;}
  if(mode==='slow')return;
 });
 try{
  const token='1'.repeat(64);side=createServer({token,receiptPath:'/tmp/nonexistent-titan-diag-fixture',appPort:await listen(app)});
  const url='http://127.0.0.1:'+(await listen(side))+ROUTE;
  const ask=()=>fetch(url,{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
  assert.equal((await ask()).health,'unverified');assert.equal(sinkHits,0);
  mode='oversized';assert.equal((await ask()).health,'unverified');
  mode='slow';const start=Date.now();assert.equal((await ask()).health,'unverified');assert(Date.now()-start<5000);
 }finally{if(side)await close(side);await close(app);await close(sink);}
});
