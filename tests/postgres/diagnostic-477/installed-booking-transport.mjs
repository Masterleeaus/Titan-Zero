import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bookingPath, createBookingReplyRelay } from '../support/front-desk-booking-reply-relay.mjs';

const run=promisify(execFile);
let observed=0;
let reportedStatus;
let fixtureFailure;
const receiver=http.createServer(async(req,res)=>{
  try {
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const content=JSON.parse(Buffer.concat(chunks));
    assert.equal(req.url,bookingPath);
    assert.equal(req.method,'POST');
    assert.equal(content.contract,'tzfd-booking/1');
    assert.match(content.idempotency_key,/^wp-booking-[a-f0-9]{64}$/);
    assert.match(req.headers['x-tzfd-nonce'],/^[a-f0-9]{32}$/);
    assert.match(req.headers['x-tzfd-signature'],/^sha256=[a-f0-9]{64}$/);
    assert.equal(content.booking.customer_email,'wire@example.test');
    observed++;
    // Fixture only: this does not represent an authoritative booking or receipt.
    res.writeHead(200,{'content-type':'application/json'});
    res.end('{"fixture":true}');
  } catch { fixtureFailure='Installed request did not match fixture contract'; res.writeHead(400).end(); }
});
const close=s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();});
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return `http://127.0.0.1:${s.address().port}${bookingPath}`;};
const relay=createBookingReplyRelay(await listen(receiver),{dropFirstConfirmedReply:true});
const proxy=http.createServer(async(req,res)=>{
  try {
    assert.equal(req.url,bookingPath);
    assert.equal(req.method,'POST');
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const reply=await relay(Buffer.concat(chunks),req.headers);
    reportedStatus=reply.status;
    res.writeHead(reply.status,reply.headers);
    res.end(reply.body);
  } catch { fixtureFailure='Disposable relay request failed';res.writeHead(502).end(); }
});
try {
  const loop=await listen(proxy);
  const fixture=fileURLToPath(new URL('./installed-booking-transport.php',import.meta.url));
  const {stdout}=await run('php',[process.env.WP_CLI,'--path='+process.env.WP_DIR,'--user=1','eval-file',fixture],
    {env:{...process.env,TZFD_PILOT_LOOPBACK:loop},timeout:30000,maxBuffer:16384});
  assert.equal(fixtureFailure,undefined);
  assert.equal(observed,1);
  assert.equal(reportedStatus,503);
  assert.match(stdout,/zero local booking rows/);
  console.log('INSTALLED_WP_TRANSPORT_OK: exact ZIP, actual WordPress HTTP client, one signed-shaped request; unconfirmed and no local write. No native PG receiver.');
} finally { await close(proxy); await close(receiver); }
