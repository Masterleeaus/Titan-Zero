import http from 'node:http';
import fs from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export const ROUTE='/api/titan-code/deployment';
const HEX=/^[a-f0-9]{64}$/;const SHA=/^[a-f0-9]{40}$/;const VERSION=/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-zA-Z0-9.-]{1,40})?$/;
const iso=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
export function validReceipt(r){return r&&r.schema==='titan-zero-deployment-receipt/v1'&&r.repository==='Masterleeaus/Titan-Zero'&&(typeof r.commit==='string'&&SHA.test(r.commit))&&(typeof r.artifactSha256==='string'&&HEX.test(r.artifactSha256))&&(typeof r.version==='string'&&VERSION.test(r.version))&&iso(r.recordedAt);}
export function createServer({token,receiptPath,appPort=5000,now=Date.now,fetcher=fetch}={}){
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
  let release=null;try{const stat=await fs.stat(receiptPath);if(stat.isFile()&&stat.size<=4096){const r=JSON.parse(await fs.readFile(receiptPath,'utf8'));if(validReceipt(r)&&Date.parse(r.recordedAt)<=now()+120000)release={commit:r.commit,version:r.version,artifactSha256:r.artifactSha256,recordedAt:r.recordedAt};}}catch{}
  let health='unverified';const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),3000);let reader;
  try{const u=`http://127.0.0.1:${appPort}/health/detailed`;const r=await fetcher(u,{redirect:'error',signal:controller.signal,headers:{Accept:'application/json'}});if(r.url===u&&/^application\/json(?:;|$)/i.test(r.headers.get('content-type')||'')&&r.body&&Number(r.headers.get('content-length')||0)<=4096){reader=r.body.getReader();let bytes=0,parts=[];while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>4096)throw Error('oversized');parts.push(Buffer.from(value));}const p=JSON.parse(Buffer.concat(parts).toString('utf8'));if(p.status==='unhealthy'&&r.status===503)health='unhealthy';else if(r.status===200&&['healthy','degraded'].includes(p.status)&&iso(p.timestamp)&&Math.abs(now()-Date.parse(p.timestamp))<=120000)health=p.status;}}
  catch{}finally{clearTimeout(timeout);controller.abort();if(reader)try{await reader.cancel();}catch{}}
  return send(200,{schema:'titan-zero-deployment-diagnostics/v1',repository:'Masterleeaus/Titan-Zero',observedAt:new Date(now()).toISOString(),health,release,releaseSource:'operator-recorded',runtimeCommitVerified:false});
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const token=(await fs.readFile(process.env.TITAN_DIAGNOSTIC_TOKEN_FILE||'/etc/titan-code-diagnostics/token','utf8')).trim();const server=createServer({token,receiptPath:process.env.TITAN_RELEASE_RECEIPT||'/var/lib/titan-code-diagnostics/release.json',appPort:Number(process.env.TITAN_APP_PORT||5000)});server.requestTimeout=8000;server.headersTimeout=5000;server.listen(Number(process.env.PORT||43131),'127.0.0.1',()=>console.log('Titan Code diagnostics listening on loopback'));}
