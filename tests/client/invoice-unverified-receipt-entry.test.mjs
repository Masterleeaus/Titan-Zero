import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blocksNewInvoiceReceipt, INVOICE_RECEIPT_VERIFICATION_LIMIT } from "../../client/src/lib/invoice-receipt-entry-policy.ts";

test("unverified history blocks new entries without blocking the exact saved retry", () => {
  assert.equal(blocksNewInvoiceReceipt(false, "unverified"), true);
  assert.equal(blocksNewInvoiceReceipt(true, "unverified"), false);
  assert.equal(blocksNewInvoiceReceipt(false, "recorded"), false);
  assert.equal(blocksNewInvoiceReceipt(false, undefined), false);
});

test("invoice UI applies the receipt-entry policy before mutation and at submit", () => {
  const page = readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const newReceiptBlocked=blocksNewInvoiceReceipt\(retry\.payment!==null,receipts\.data\?\.evidence,receipts\.data\?\.receipts\?\.length\)/);
  const recordStart = page.indexOf("const record=(e:FormEvent)=>{");
  const guard = page.indexOf("if(newReceiptBlocked)", recordStart);
  const mutation = page.indexOf("payment.mutate(", recordStart);
  assert.ok(recordStart >= 0 && guard > recordStart && mutation > guard);
  assert.match(page, /disabled=\{locked\|\|newReceiptBlocked\|\|/);
});

test("fresh entry respects the complete-history bound without denying exact retry", () => {
  assert.equal(INVOICE_RECEIPT_VERIFICATION_LIMIT,500);
  for(const count of [0,499]) assert.equal(blocksNewInvoiceReceipt(false,"recorded",count),false);
  for(const count of [500,501]){
    assert.equal(blocksNewInvoiceReceipt(false,"recorded",count),true);
    assert.equal(blocksNewInvoiceReceipt(true,"recorded",count),false);
  }
});
test("receipt UI explains both missing evidence and the verification limit", () => {
  const page=readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx",import.meta.url),"utf8");
  const server=readFileSync(new URL("../../server/modules/business/service-invoice-store.mjs",import.meta.url),"utf8");
  assert.match(server,new RegExp("const RECEIPT_LIMIT="+INVOICE_RECEIPT_VERIFICATION_LIMIT+";"));
  assert.match(page,/Complete receipt history could not be verified/);
  assert.match(page,/history may exceed the verification limit/);
  assert.match(page,/receiptData\.receipts\.length>=INVOICE_RECEIPT_VERIFICATION_LIMIT/);
  assert.match(page,/An exact saved pending receipt may still be retried/);
  assert.doesNotMatch(page,/Recorded receipts do not match the invoice balance\./);
});
