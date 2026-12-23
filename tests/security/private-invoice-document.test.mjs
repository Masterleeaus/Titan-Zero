import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { privateInvoiceDocument, PRIVATE_INVOICE_CSP } from '../../server/utils/private-invoice-document.ts';
const build = `<html><head>
<script>window.secretBranding='private'</script><script src="https://js.stripe.com/v3/"></script>
<link rel="preconnect" href="https://fonts.gstatic.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<link rel="icon" href="https://branding.example.test/icon"><link rel="stylesheet" crossorigin href="/assets/index-ABC.css">
<link rel="modulepreload" crossorigin href="/assets/chunk-XYZ.js"><script type="module" crossorigin src="/assets/index-ABC.js"></script>
</head><body><div id="root"></div></body></html>`;
test('private invoice document emits only validated local build references and no shared HTML scripts', () => {
 const output = privateInvoiceDocument(build);
 assert.match(output, /<div id="root"><\/div>/);
 assert.match(output, /src="\/assets\/index-ABC.js"/);
 assert.match(output, /href="\/assets\/index-ABC.css"/);
 assert.match(output, /href="\/assets\/chunk-XYZ.js"/);
 assert.doesNotMatch(output, /https?:|secretBranding|preconnect|rel="icon"/);
 assert.match(PRIVATE_INVOICE_CSP, /script-src 'self'/);
 assert.match(PRIVATE_INVOICE_CSP, /connect-src 'self'/);
 assert.match(PRIVATE_INVOICE_CSP, /default-src 'none'/);
 assert.doesNotMatch(PRIVATE_INVOICE_CSP, /script-src[^;]*unsafe-inline|https?:|\*/);
});
test('unexpected build asset shapes refuse private document rather than fall back to shared HTML', () => {
 for (const invalid of ['', build.replace('/assets/index-ABC.js','//host/private.js'), build.replace('/assets/index-ABC.css','/outside.css'), build.replace('</head>','<script type="module" src="/assets/another.js"></script></head>')]) {
  assert.throws(() => privateInvoiceDocument(invalid), /assets unavailable/);
 }
});
test('production private document is served before static and generic fallback with restrictive CSP', () => {
 const src = readFileSync(new URL('../../server/index.ts', import.meta.url),'utf8');
 const start = src.indexOf('A bearer document is isolated');
 const stop = src.indexOf('app.use(express.static(distPath))');
 assert.ok(start > 0 && stop > start);
 const isolated = src.slice(start,stop);
 assert.match(isolated,/isPrivateInvoicePage\(req\.originalUrl \|\| req\.path\)/);
 assert.match(isolated,/Content-Security-Policy.*PRIVATE_INVOICE_CSP/);
 assert.match(isolated,/privateInvoiceDocument\(html\)/);
 assert.match(isolated,/status\(503\)/);
 assert.doesNotMatch(isolated,/sendFile|injectSeoMetaTags|req\.path.*logger/);
});
