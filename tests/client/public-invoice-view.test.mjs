import test from "node:test";
import assert from "node:assert/strict";
import { customerInvoicePagePath, customerInvoiceApiPath, verifiedCustomerInvoice, customerMoney, formatBsb, shareLinkPath, verifiedShareLinkStatus, verifiedShareLinkCreation } from "../../client/src/lib/public-invoice-view.ts";

const co = "10000000-0000-4000-8000-000000000001", id = "10000000-0000-4000-8000-000000000002", link = "10000000-0000-4000-8000-000000000003";
const token = "Ab_-".repeat(10) + "xyz";
const view = {
  contract: "customer-invoice-view.v1", businessName: "Sparkle Cleaning", reference: id, status: "partial", currency: "AUD",
  subtotalCents: 15000, taxCents: 1500, totalCents: 16500, paidCents: 6000, balanceCents: 10500,
  dueAt: "2027-01-10T00:00:00.000Z", issuedAt: "2026-12-22T00:00:00.000Z", paidAt: null, linkExpiresAt: "2027-03-22T00:00:00.000Z",
  payment: { evidence: "configured", methods: [
    { method: "payid", recipientName: "Sparkle Pty Ltd", payidValue: "pay@example.test", bankBsb: null, bankAccountNumber: null, paymentTerms: "7 days" },
    { method: "bank_transfer", recipientName: "Sparkle Pty Ltd", payidValue: null, bankBsb: "062000", bankAccountNumber: "12345678", paymentTerms: "" },
    { method: "cash", recipientName: "Sparkle Pty Ltd", payidValue: null, bankBsb: null, bankAccountNumber: null, paymentTerms: "" },
  ] },
};

test("customer links keep only a company id and a complete secret", () => {
  assert.equal(token.length, 43);
  assert.equal(customerInvoicePagePath(co.toUpperCase(), token), "/invoice-view/" + co + "/" + token);
  assert.equal(customerInvoiceApiPath(co, token), "/api/public/invoice-view/" + co + "/" + token);
  for (const [c, t] of [[co, token.slice(1)], [co, token + "a"], [co, token.slice(1) + "/"], ["../x", token]]) assert.throws(() => customerInvoiceApiPath(c, t));
});

test("the customer view is checked against its own contract", () => {
  assert.equal(verifiedCustomerInvoice(view).balanceCents, 10500);
  const paid = { ...view, status: "paid", paidCents: 16500, balanceCents: 0, paidAt: "2026-12-23T00:00:00.000Z", payment: { evidence: "paid", methods: [] } };
  assert.equal(verifiedCustomerInvoice(paid).status, "paid");
  const voided = { ...view, status: "void", paidCents: 0, balanceCents: 0, payment: { evidence: "not_payable", methods: [] } };
  assert.equal(verifiedCustomerInvoice(voided).balanceCents, 0);
  const bad = [
    { ...view, contract: "other" }, { ...view, balanceCents: 1 }, { ...view, totalCents: 1 }, { ...view, status: "draft" },
    { ...view, reference: "x" }, { ...view, businessName: " " }, { ...view, status: "paid" }, { ...view, issuedAt: "bad" },
    { ...paid, payment: view.payment }, { ...voided, payment: view.payment },
    { ...paid, payment: { evidence: "not_payable", methods: [] } },
    { ...voided, payment: { evidence: "paid", methods: [] } },
    { ...view, payment: { evidence: "paid", methods: [] } },
    { ...view, payment: { evidence: "not_payable", methods: [] } },
    { ...view, payment: { evidence: "configured", methods: [] } }, { ...view, payment: { evidence: "not_configured", methods: view.payment.methods } },
    { ...view, payment: { evidence: "configured", methods: [view.payment.methods[0], view.payment.methods[0]] } },
    { ...view, payment: { evidence: "configured", methods: [{ ...view.payment.methods[1], bankBsb: "62000" }] } },
    { ...view, payment: { evidence: "configured", methods: [{ ...view.payment.methods[2], payidValue: "x" }] } },
    null,
  ];
  for (const b of bad) assert.throws(() => verifiedCustomerInvoice(b), /couldn't be checked/, JSON.stringify(b));
});

test("money and bank details are shown exactly", () => {
  assert.equal(customerMoney(10500, "AUD"), "AUD 105.00");
  assert.equal(customerMoney(7, "AUD"), "AUD 0.07");
  assert.throws(() => customerMoney(1.5, "AUD"));
  assert.equal(formatBsb("062000"), "062-000");
});

test("owner link status and the one-time secret are checked before showing them", () => {
  assert.equal(shareLinkPath(id, "status"), "/api/desk/business/invoices/" + id + "/share-link");
  assert.equal(shareLinkPath(id, "revoke"), "/api/desk/business/invoices/" + id + "/share-link/revoke");
  assert.throws(() => shareLinkPath("../x", "create"));
  assert.deepEqual(verifiedShareLinkStatus({ invoiceId: id, link: null }, id), { invoiceId: id, link: null });
  const status = { invoiceId: id, link: { id: link, createdAt: "2026-12-22T00:00:00.000Z", expiresAt: "2027-03-22T00:00:00.000Z", expired: false } };
  assert.equal(verifiedShareLinkStatus(status, id).link.id, link);
  assert.throws(() => verifiedShareLinkStatus(status, co), /Invoice changed/);
  assert.throws(() => verifiedShareLinkStatus({ invoiceId: id, link: { ...status.link, expired: "no" } }, id));
  const createdLink = verifiedShareLinkCreation({ id: link, invoiceId: id, token, expiresAt: "2027-03-22T00:00:00.000Z" }, id, co);
  assert.equal(createdLink.path, "/invoice-view/" + co + "/" + token);
  assert.throws(() => verifiedShareLinkCreation({ id: link, invoiceId: co, token, expiresAt: "2027-03-22T00:00:00.000Z" }, id, co));
  assert.throws(() => verifiedShareLinkCreation({ id: link, invoiceId: id, token: "short", expiresAt: "2027-03-22T00:00:00.000Z" }, id, co));
});
