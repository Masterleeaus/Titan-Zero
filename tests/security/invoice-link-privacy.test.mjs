import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isPrivateInvoicePage, isSensitiveInvoicePath, redactWebhookTokenPath } from '../../server/utils/redact-webhook-path.ts';

const secret = 'synthetic-invoice-link-secret-only-for-tests';
const company = 'synthetic-company';
test('all invoice bearer routes redact secrets including malformed paths and query strings', () => {
  for (const path of [
    `/api/public/invoice-view/${company}/${secret}`,
    `/invoice-view/${company}/${secret}?extra=${secret}`,
    `/API/PUBLIC/INVOICE-VIEW/${secret}/`,
    `/api/public/invoice-view/${secret}/extra`,
    `/api/desk/business/invoices/${company}/share-link/revoke`,
  ]) {
    assert.equal(isSensitiveInvoicePath(path), true);
    assert.ok(!redactWebhookTokenPath(path).includes(secret));
    assert.ok(!redactWebhookTokenPath(path).includes(company));
  }
  assert.equal(isSensitiveInvoicePath('/api/desk/business/invoices'), false);
  assert.equal(redactWebhookTokenPath('/api/other?x=1'), '/api/other');
  assert.equal(isPrivateInvoicePage('/invoice-view/x/y'), true);
  assert.equal(isPrivateInvoicePage('/api/public/invoice-view/x/y'), false);
});
test('application middleware suppresses private response logging and SEO injection', () => {
  const src = fs.readFileSync(new URL('../../server/index.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('if (!sensitiveInvoice && !omitAuthResponseBody(path)) capturedJsonResponse = bodyJson;'));
  assert.ok(src.includes("sensitiveInvoice ? 'Invoice request failed'"));
  assert.ok(src.includes("res.setHeader('Referrer-Policy', 'no-referrer')"));
  assert.ok(src.includes("res.setHeader('Cache-Control', 'no-store')"));
  assert.ok(src.includes("res.setHeader('X-Robots-Tag', 'noindex, nofollow')"));
  assert.ok(src.includes("if (!isPrivateInvoicePage(req.originalUrl || req.path) && !req.path.startsWith('/api')"));
  assert.ok(src.includes('if (!isPrivateInvoicePage(req.originalUrl || req.path)) html = await injectSeoMetaTags'));
});

test('private client view bypasses normal analytics and drops data after failed revalidation', () => {
  const app = fs.readFileSync(new URL('../../client/src/App.tsx', import.meta.url), 'utf8');
  const entry = app.slice(app.indexOf('export default function App()'));
  assert.ok(entry.indexOf('if (privateInvoice)') < entry.indexOf('<AnalyticsScripts />'));
  assert.ok(entry.includes('if (privateInvoice !== initialPrivateInvoice) window.location.reload()'));
  assert.ok(entry.includes('client={privateInvoiceQueryClient}'));
  const page = fs.readFileSync(new URL('../../client/src/pages/PublicInvoicePage.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('const i = view.isError ? undefined : view.data;'));
  assert.ok(page.includes('gcTime: 0'));
  assert.ok(page.includes('cache: "no-store", signal'));
});
