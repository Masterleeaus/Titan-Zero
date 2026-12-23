import http from 'node:http';
import fs from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export const ROUTE='/api/titan-code/deployment';
const HEX=/^[a-f0-9]{64}$/;const SHA=/^[a-f0-9]{40}$/;const VERSION=/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-zA-Z0-9.-]{1,40})?$/;
const iso=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
export function validReceipt(r){return r&&r.schema==='titan-zero-deployment-receipt/v1'&&r.repository==='Masterleeaus/Titan-Zero'&&(typeof r.commit==='string'&&SHA.test(r.commit))&&(typeof r.artifactSha256==='string'&&HEX.test(r.artifactSha256))&&(typeof r.version==='string'&&VERSION.test(r.version))&&iso(r.recordedAt);}
// Use an explicit direct agent, not global fetch (which may honour proxy env).
// The diagnostic endpoint must never forward even its local probe to an external proxy.
function localHealth(port,now){
 return new Promise(resolve=>{
  const agent=new http.Agent({keepAlive:false});let finished=false,timer,request;
  const finish=value=>{if(finished)return;finished=true;clearTimeout(timer);request?.destroy();agent.destroy();resolve(value);};
  try{
   request=http.get({hostname:'127.0.0.1',port,path:'/health/detailed',agent,headers:{Accept:'application/json'}},response=>{
    if(!/^application\/json(?:;|$)/i.test(response.headers['content-type']||'')||Number(response.headers['content-length']||0)>4096){finish('unverified');return;}
    let bytes=0;const parts=[];
    response.on('data',chunk=>{bytes+=chunk.length;if(bytes>4096)finish('unverified');else parts.push(chunk);});
    response.on('error',()=>finish('unverified'));
    response.on('end',()=>{if(finished)return;try{const p=JSON.parse(Buffer.concat(parts).toString('utf8'));if(p.status==='unhealthy'&&response.statusCode===503)finish('unhealthy');else if(response.statusCode===200&&['healthy','degraded'].includes(p.status)&&iso(p.timestamp)&&Math.abs(now()-Date.parse(p.timestamp))<=120000)finish(p.status);else finish('unverified');}catch{finish('unverified');}});
   });
   request.on('error',()=>finish('unverified'));timer=setTimeout(()=>finish('unverified'),3000);
  }catch{finish('unverified');}
 });
}
async function readReceipt(receiptPath,now){
 let handle;
 try{
  handle=await fs.open(receiptPath,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW|fsConstants.O_NONBLOCK);
  const stat=await handle.stat();if(!stat.isFile()||stat.size>4096)return null;
  const buffer=Buffer.alloc(4097);let received=0;
  while(received<buffer.length){const {bytesRead}=await handle.read(buffer,received,buffer.length-received,received);if(!bytesRead)break;received+=bytesRead;}
  if(received>4096)return null;
  const r=JSON.parse(buffer.subarray(0,received).toString('utf8'));
  return validReceipt(r)&&Date.parse(r.recordedAt)<=now()+120000?{commit:r.commit,version:r.version,artifactSha256:r.artifactSha256,recordedAt:r.recordedAt}:null;
 }catch{return null;}finally{if(handle)await handle.close().catch(()=>{});}
}
export function createServer({token,receiptPath,appPort=5000,now=Date.now,healthProbe=localHealth}={}){
 if(typeof token!=='string'||!HEX.test(token))throw Error('Set a 32-byte lowercase hex diagnostic token');
 if(!receiptPath||!Number.isInteger(appPort)||appPort<1||appPort>65535)throw Error('Invalid local configuration');
 const expected=Buffer.from('Bearer '+token);let failures=0,windowStart=now();
 return http.createServer(async(req,res)=>{
  const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(data));};
  if(req.url!==ROUTE)return send(404,{error:'not-found'});
  if(req.method!=='GET'||req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0)return send(405,{error:'read-only'});
  if(now()-windowStart>=60000){windowStart=now();failures=0;}
  const auth=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');
  if(auth.length!==expected.length||!timingSafeEqual(auth,expected)){failures++;return send(failures>30?429:401,{error:'authentication-required'});}
  const release=await readReceipt(receiptPath,now);
  let health='unverified';try{const observed=await healthProbe(appPort,now);if(['healthy','degraded','unhealthy'].includes(observed))health=observed;}catch{}
  return send(200,{schema:'titan-zero-deployment-diagnostics/v1',repository:'Masterleeaus/Titan-Zero',observedAt:new Date(now()).toISOString(),health,release,releaseSource:'operator-recorded',runtimeCommitVerified:false});
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const token=(await fs.readFile(process.env.TITAN_DIAGNOSTIC_TOKEN_FILE||'/etc/titan-code-diagnostics/token','utf8')).trim();const server=createServer({token,receiptPath:process.env.TITAN_RELEASE_RECEIPT||'/var/lib/titan-code-diagnostics/release.json',appPort:Number(process.env.TITAN_APP_PORT||5000)});server.requestTimeout=8000;server.headersTimeout=5000;server.listen(Number(process.env.PORT||43131),'127.0.0.1',()=>console.log('Titan Code diagnostics listening on loopback'));}
