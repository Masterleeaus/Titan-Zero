import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blocksNewInvoiceReceipt } from "../../client/src/lib/invoice-receipt-entry-policy.ts";

test("unverified history blocks new entries without blocking the exact saved retry", () => {
  assert.equal(blocksNewInvoiceReceipt(false, "unverified"), true);
  assert.equal(blocksNewInvoiceReceipt(true, "unverified"), false);
  assert.equal(blocksNewInvoiceReceipt(false, "recorded"), false);
  assert.equal(blocksNewInvoiceReceipt(false, undefined), false);
});

test("invoice UI applies the receipt-entry policy before mutation and at submit", () => {
  const page = readFileSync(new URL("../../client/src/pages/BusinessInvoicesPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const newReceiptBlocked=blocksNewInvoiceReceipt\(retry\.payment!==null,receipts\.data\?\.evidence\)/);
  const recordStart = page.indexOf("const record=(e:FormEvent)=>{");
  const guard = page.indexOf("if(newReceiptBlocked)", recordStart);
  const mutation = page.indexOf("payment.mutate(", recordStart);
  assert.ok(recordStart >= 0 && guard > recordStart && mutation > guard);
  assert.match(page, /disabled=\{locked\|\|newReceiptBlocked\|\|/);
});
