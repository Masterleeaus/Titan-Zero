// Customer invoice view (#1115). The share link secret is the only credential; the server owns
// every amount and instruction. These checks refuse a response that doesn't fit the contract.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX = 2147483647;
const money = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX;
const date = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

export type CustomerPaymentMethod = {
  method: "cash" | "payid" | "bank_transfer"; recipientName: string; payidValue: string | null;
  bankBsb: string | null; bankAccountNumber: string | null; paymentTerms: string;
};
export type CustomerInvoiceView = {
  contract: "customer-invoice-view.v1"; businessName: string; reference: string;
  status: "sent" | "partial" | "overdue" | "paid" | "void"; currency: string;
  subtotalCents: number; taxCents: number; totalCents: number; paidCents: number; balanceCents: number;
  dueAt: string | null; issuedAt: string; paidAt: string | null; linkExpiresAt: string;
  payment: { evidence: "configured" | "not_configured" | "paid" | "not_payable"; methods: CustomerPaymentMethod[] };
};

/** Path the customer opens. Owners copy this from the invoice workspace. */
export function customerInvoicePagePath(companyId: string, token: string) {
  if (!UUID.test(companyId) || !TOKEN.test(token)) throw new Error("Invalid invoice link.");
  return "/invoice-view/" + companyId.toLowerCase() + "/" + token;
}
export function customerInvoiceApiPath(companyId: string, token: string) {
  if (!UUID.test(companyId) || !TOKEN.test(token)) throw new Error("This invoice link is not complete. Check you copied the whole link.");
  return "/api/public/invoice-view/" + companyId.toLowerCase() + "/" + token;
}

export function verifiedCustomerInvoice(value: unknown): CustomerInvoiceView {
  const fail = (): never => { throw new Error("The invoice couldn't be checked. Ask the business for a new link."); };
  if (!value || typeof value !== "object") return fail();
  const v = value as Partial<CustomerInvoiceView>;
  if (v.contract !== "customer-invoice-view.v1" || typeof v.businessName !== "string" || !v.businessName.trim() ||
    typeof v.reference !== "string" || !UUID.test(v.reference) ||
    !["sent", "partial", "overdue", "paid", "void"].includes(v.status as string) ||
    typeof v.currency !== "string" || !/^[A-Z]{3}$/.test(v.currency) ||
    ![v.subtotalCents, v.taxCents, v.totalCents, v.paidCents, v.balanceCents].every(money) ||
    !date(v.issuedAt) || !date(v.linkExpiresAt) || (v.dueAt !== null && !date(v.dueAt)) || (v.paidAt !== null && !date(v.paidAt)))
    return fail();
  const n = v as CustomerInvoiceView;
  if (n.subtotalCents + n.taxCents !== n.totalCents || n.paidCents > n.totalCents ||
    n.balanceCents !== (n.status === "void" ? 0 : n.totalCents - n.paidCents) ||
    (n.status === "paid") !== (n.paidCents === n.totalCents && n.paidAt !== null)) return fail();
  const p = n.payment;
  if (!p || typeof p !== "object" || !["configured", "not_configured", "paid", "not_payable"].includes(p.evidence) || !Array.isArray(p.methods) ||
    (p.evidence === "configured") !== (p.methods.length > 0) || p.methods.length > 3) return fail();
  // Never show payment instructions on a settled or cancelled invoice, even
  // if an inconsistent response arrives during a concurrent status change.
  if (n.status === "paid" ? p.evidence !== "paid" :
      n.status === "void" ? p.evidence !== "not_payable" :
      p.evidence !== "configured" && p.evidence !== "not_configured") return fail();
  const seen = new Set<string>();
  for (const m of p.methods) {
    if (!m || !["cash", "payid", "bank_transfer"].includes(m.method) || seen.has(m.method) ||
      typeof m.recipientName !== "string" || !m.recipientName.trim() || typeof m.paymentTerms !== "string") return fail();
    seen.add(m.method);
    if (m.method === "cash" && (m.payidValue !== null || m.bankBsb !== null || m.bankAccountNumber !== null)) return fail();
    if (m.method === "payid" && (typeof m.payidValue !== "string" || !m.payidValue.trim() || m.bankBsb !== null || m.bankAccountNumber !== null)) return fail();
    if (m.method === "bank_transfer" && (m.payidValue !== null || !/^\d{6}$/.test(m.bankBsb ?? "") || !/^\d{6,10}$/.test(m.bankAccountNumber ?? ""))) return fail();
  }
  return n;
}

export function customerMoney(cents: number, currency: string) {
  if (!money(cents)) throw new Error("Invalid amount.");
  return currency + " " + Math.floor(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}
export function formatBsb(bsb: string) { return /^\d{6}$/.test(bsb) ? bsb.slice(0, 3) + "-" + bsb.slice(3) : bsb; }

// Owner/admin side: the share link status and the one-time secret returned on creation.
export type ShareLinkStatus = { invoiceId: string; link: { id: string; createdAt: string; expiresAt: string; expired: boolean } | null };
export function shareLinkPath(invoiceId: string, action: "status" | "create" | "revoke") {
  if (!UUID.test(invoiceId)) throw new Error("Invalid invoice identifier.");
  return "/api/desk/business/invoices/" + invoiceId + "/share-link" + (action === "revoke" ? "/revoke" : "");
}
export function verifiedShareLinkStatus(value: unknown, invoiceId: string): ShareLinkStatus {
  const v = value as ShareLinkStatus | null;
  if (!v || v.invoiceId !== invoiceId) throw new Error("Invoice changed. Refresh the invoice.");
  if (v.link === null) return { invoiceId, link: null };
  const l = v.link;
  if (!l || typeof l.id !== "string" || !UUID.test(l.id) || !date(l.createdAt) || !date(l.expiresAt) || typeof l.expired !== "boolean")
    throw new Error("Customer link status unavailable. Refresh the invoice.");
  return { invoiceId, link: { id: l.id, createdAt: l.createdAt, expiresAt: l.expiresAt, expired: l.expired } };
}
export function verifiedShareLinkCreation(value: unknown, invoiceId: string, companyId: string) {
  const v = value as { id?: unknown; invoiceId?: unknown; token?: unknown; expiresAt?: unknown } | null;
  if (!v || v.invoiceId !== invoiceId || typeof v.id !== "string" || !UUID.test(v.id) || typeof v.token !== "string" || !TOKEN.test(v.token) || !date(v.expiresAt))
    throw new Error("The customer link couldn't be confirmed. Refresh and check the link status before sharing anything.");
  return { path: customerInvoicePagePath(companyId, v.token), expiresAt: v.expiresAt };
}
