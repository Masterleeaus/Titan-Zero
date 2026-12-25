// UI hints only; the tenant-scoped invoice API owns lifecycle and balances.
import type { Quote } from "./business-quote-form";
import type { Job } from "./business-job-form";
import { INVOICE_RECEIPT_VERIFICATION_LIMIT } from "./invoice-receipt-entry-policy.ts";
export const invoicesPath = "/api/desk/business/invoices";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 2147483647;
export const paymentMethods = ["cash", "payid", "bank_transfer", "card", "other"] as const;
export type PaymentMethod = typeof paymentMethods[number];
export const directPaymentMethods = ["cash", "payid", "bank_transfer"] as const;
export type DirectPaymentMethod = typeof directPaymentMethods[number];
export type InvoiceStatus = "draft" | "sent" | "partial" | "overdue" | "paid" | "void";
export type InvoiceAction = "issue" | "mark_overdue" | "void";
export type Invoice = {
  id: string; companyId: string; quoteId: string; workOrderId: string; clientId: string;
  status: InvoiceStatus; currency: string; subtotalCents: number; taxCents: number;
  totalCents: number; paidCents: number; dueAt: string | null; issuedAt: string | null; paidAt: string | null;
};
export type Payment = { amountCents: number; currency: string; method: PaymentMethod; idempotencyKey: string;
  receivedOn: string; reference: string; evidenceNote: string; confirmedReceived: true };
const money = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= MAX;
const validCurrency = (v: string) => /^[A-Z]{3}$/.test(v);
const validDateOnly = (v:string) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v+"T00:00:00.000Z")) && new Date(v+"T00:00:00.000Z").toISOString().slice(0,10) === v;
const validEvidenceText = (v:unknown,max:number):v is string => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= max && !Array.prototype.some.call(v, (_, index: number) => { const code = v.charCodeAt(index); return code <= 31 || code === 127; });
export function invoicePath(id: string, action: "status" | "payments" | "payment-instructions") {
  if (!UUID.test(id)) throw new Error("Invalid invoice identifier.");
  return invoicesPath + "/" + id + "/" + action;
}
export const paymentMethodSettingsPath = "/api/desk/business/payment-methods";
export function paymentMethodPath(method: DirectPaymentMethod) {
  if (!directPaymentMethods.includes(method)) throw new Error("Invalid payment method.");
  return paymentMethodSettingsPath + "/" + method;
}
export function quoteInvoicePath(id: string) {
  if (!UUID.test(id)) throw new Error("Invalid quote identifier.");
  return "/api/desk/business/quotes/" + id + "/invoice";
}
export function invoiceCandidates(quotes: Quote[], jobs: Job[], invoices: Invoice[], companyId: string) {
  if ([...quotes, ...jobs, ...invoices].some(r => r.companyId !== companyId)) throw new Error("Company changed.");
  return quotes.filter(q => q.status === "approved" && q.workOrderId && q.currency &&
    jobs.some(j => j.id === q.workOrderId && j.status === "completed" && j.clientId === q.clientId &&
      j.currency === q.currency && j.totalCents === q.totalCents) &&
    !invoices.some(i => i.quoteId === q.id));
}
// A quote navigation hint can resolve only a unique exact invoice already
// present in the verified current page. No match is not proof of absence.
export function linkedExistingInvoice(quoteId: string, rows: readonly Invoice[], companyId: string): Invoice | null {
  if (!UUID.test(quoteId) || !UUID.test(companyId) || rows.some(row => row.companyId !== companyId)) return null;
  const matches = rows.filter(row => row.quoteId === quoteId);
  return matches.length === 1 && UUID.test(matches[0].id) ? matches[0] : null;
}
// Read-only review of a directly linked quote outside the recent candidate
// window. A partial invoice page cannot establish whether an invoice exists.
export function checkedLinkedQuoteForReview(value: unknown, quoteId: string, companyId: string): Quote {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Linked quote unavailable.");
  const quote = value as Quote;
  if (!UUID.test(quoteId) || !UUID.test(companyId) || quote.id !== quoteId || quote.companyId !== companyId ||
    !UUID.test(quote.clientId) || (quote.workOrderId !== null && !UUID.test(quote.workOrderId)) ||
    (quote.propertyId !== null && !UUID.test(quote.propertyId)) || !["draft","sent","approved","declined","expired"].includes(quote.status)) throw Error("Linked quote unavailable.");
  return quote;
}
export function exactLinkedInvoiceReview(quote: Quote, job: Job | null, quoteId: string, companyId: string) {
  const q = checkedLinkedQuoteForReview(quote,quoteId,companyId);
  const neutral = {quoteId:q.id,jobId:null,matchingCompletedWork:false};
  if (q.status !== "approved" || !q.workOrderId || !job || job.companyId !== companyId ||
    job.id !== q.workOrderId || job.clientId !== q.clientId || job.propertyId !== q.propertyId) return neutral;
  return {quoteId:q.id,jobId:job.id,matchingCompletedWork:invoiceCandidates([q],[job],[],companyId).length === 1 &&
    q.currency !== null && validCurrency(q.currency) && [q.subtotalCents,q.taxCents,q.totalCents].every(money) && q.subtotalCents+q.taxCents===q.totalCents};
}
/** Confirm the canonical invoice belongs to the selected immutable approved quote.
 * A replay can legitimately return a later status or the original due date. */
export function verifyInvoiceCreation(value:unknown,companyId:string,quote:Pick<Quote,"id"|"companyId"|"clientId"|"workOrderId"|"status"|"currency"|"subtotalCents"|"taxCents"|"totalCents">,dueAt:string|null) {
  const fail=()=>{throw new Error("Invoice creation receipt could not be verified. Refresh recorded invoices before retrying.");};
  if(!value||typeof value!=="object"||quote.companyId!==companyId||quote.status!=="approved"||
    !UUID.test(quote.id)||!quote.workOrderId||!UUID.test(quote.workOrderId)||!UUID.test(quote.clientId))return fail();
  const result=value as {created?:unknown;invoice?:Invoice};
  const i=result.invoice;
  if(typeof result.created!=="boolean"||!i||typeof i.id!=="string"||!UUID.test(i.id)||
    i.companyId!==companyId||i.quoteId!==quote.id||i.clientId!==quote.clientId||i.workOrderId!==quote.workOrderId||
    i.currency!==quote.currency||i.subtotalCents!==quote.subtotalCents||i.taxCents!==quote.taxCents||i.totalCents!==quote.totalCents)return fail();
  invoiceBalance(i);
  if(result.created&&(i.status!=="draft"||i.paidCents!==0||i.issuedAt!==null||i.paidAt!==null||
    (dueAt===null?i.dueAt!==null:typeof i.dueAt!=="string"||!Number.isFinite(Date.parse(dueAt))||Date.parse(i.dueAt)!==Date.parse(dueAt))))return fail();
  return {created:result.created,invoice:i};
}
export function duePayload(value: string, now = Date.now()) {
  if (!value) return { dueAt: null };
  const due = new Date(value);
  if (!Number.isFinite(due.getTime()) || due.getTime() <= now) throw new Error("Choose a future due date.");
  return { dueAt: due.toISOString() };
}
export function invoiceBalance(i: Invoice) {
  if (![i.subtotalCents, i.taxCents, i.totalCents, i.paidCents].every(money) ||
    i.subtotalCents + i.taxCents !== i.totalCents || i.paidCents > i.totalCents || !validCurrency(i.currency))
    throw new Error("Invalid invoice balance. Refresh the invoice.");
  const valid = (["draft","void"].includes(i.status) && i.paidCents === 0) ||
    (i.status === "sent" && i.paidCents === 0 && i.totalCents > 0) ||
    (i.status === "partial" && i.paidCents > 0 && i.paidCents < i.totalCents) ||
    (i.status === "overdue" && i.paidCents < i.totalCents) ||
    (i.status === "paid" && i.paidCents === i.totalCents);
  if (!valid) throw new Error("Invalid invoice state. Refresh the invoice.");
  return i.totalCents - i.paidCents;
}
export function invoiceActions(i: Invoice, now = Date.now()): InvoiceAction[] {
  invoiceBalance(i);
  const due = i.dueAt === null ? null : Date.parse(i.dueAt);
  if (due !== null && !Number.isFinite(due)) return [];
  const actions: InvoiceAction[] = [];
  if (i.status === "draft" && (due === null || due >= now)) actions.push("issue");
  if (["sent", "partial"].includes(i.status) && due !== null && due < now) actions.push("mark_overdue");
  if (i.paidCents === 0 && !["paid", "void"].includes(i.status)) actions.push("void");
  return actions;
}
export function canRecordPayment(i: Invoice) {
  return invoiceBalance(i) > 0 && ["sent", "partial", "overdue"].includes(i.status);
}
export function paymentPayload(i: Invoice, amount: string, method: PaymentMethod, key: string,
  evidence:{receivedOn:string;reference:string;evidenceNote:string;confirmedReceived:boolean}): Payment {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!m || !canRecordPayment(i)) throw new Error("Enter a valid amount for a payable invoice.");
  const amountCents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (!money(amountCents) || amountCents === 0 || amountCents > invoiceBalance(i)) throw new Error("Payment must be positive and no more than the outstanding balance.");
  if (!paymentMethods.includes(method) || !/^[A-Za-z0-9_-]{1,128}$/.test(key) || !evidence ||
    !validDateOnly(evidence.receivedOn) || !validEvidenceText(evidence.reference,128) ||
    !validEvidenceText(evidence.evidenceNote,1000) || evidence.confirmedReceived !== true)
    throw new Error("Enter the receipt date, reference, evidence checked, and confirm the funds were actually received.");
  return Object.freeze({ amountCents, currency: i.currency, method, idempotencyKey: key,
    receivedOn:evidence.receivedOn,reference:evidence.reference,evidenceNote:evidence.evidenceNote,confirmedReceived:true });
}
export function pendingPayment(value: string, currency: string): Payment {
  const p = JSON.parse(value) as Payment;
  if (!p || !money(p.amountCents) || p.amountCents === 0 || p.currency !== currency || !validCurrency(currency) ||
    !paymentMethods.includes(p.method) || typeof p.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(p.idempotencyKey) ||
    !validDateOnly(p.receivedOn) || !validEvidenceText(p.reference,128) || !validEvidenceText(p.evidenceNote,1000) || p.confirmedReceived !== true)
    throw new Error("Saved payment retry is invalid. Reconcile the recorded payment before retrying.");
  return { amountCents: p.amountCents, currency, method: p.method, idempotencyKey: p.idempotencyKey,
    receivedOn:p.receivedOn,reference:p.reference,evidenceNote:p.evidenceNote,confirmedReceived:true };
}
export function paymentStorageKey(companyId: string, invoiceId: string) {
  if (!UUID.test(companyId) || !UUID.test(invoiceId)) throw new Error("Invalid payment scope.");
  return "business-payment-retry:" + companyId + ":" + invoiceId;
}
// Confirm against the actual submitted payment before the durable retry is cleared.
// Exact-key replays may return only the canonical receipt ID; the server checks
// their identity and locked balance. A newly created receipt must include evidence.
export function paymentReceipt(value: unknown, invoice: Invoice, payment: Payment) {
  invoiceBalance(invoice);
  if (!money(payment.amountCents) || payment.amountCents === 0 || payment.currency !== invoice.currency)
    throw new Error("Payment receipt not confirmed.");
  if (!value || typeof value !== "object") throw new Error("Payment receipt not confirmed.");
  const p = value as { created?: unknown; paymentId?: unknown; invoice?: Invoice };
  if (typeof p.created !== "boolean" || typeof p.paymentId !== "string" || !UUID.test(p.paymentId) ||
    (p.created && !p.invoice)) throw new Error("Payment receipt not confirmed.");
  if (p.invoice) {
    const row = p.invoice;
    invoiceBalance(row);
    if (row.companyId !== invoice.companyId || row.id !== invoice.id ||
      row.quoteId !== invoice.quoteId || row.workOrderId !== invoice.workOrderId || row.clientId !== invoice.clientId ||
      row.currency !== invoice.currency || row.subtotalCents !== invoice.subtotalCents ||
      row.taxCents !== invoice.taxCents || row.totalCents !== invoice.totalCents ||
      row.paidCents < Math.max(invoice.paidCents, payment.amountCents) ||
      (p.created && row.paidCents < invoice.paidCents + payment.amountCents))
      throw new Error("Payment receipt not confirmed.");
  }
  return p.paymentId;
}

export const invoicePageSize = 50;
export function invoiceListPath(offset = 0) {
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw new Error("Invalid invoice page.");
  return invoicesPath + "?limit=" + invoicePageSize + "&offset=" + offset;
}
export function invoiceDetailPath(id: string) {
  if (!UUID.test(id)) throw new Error("Enter a complete invoice reference.");
  return invoicesPath + "/" + id.toLowerCase();
}
export function verifiedInvoice(value: Invoice, companyId: string, id: string): Invoice {
  if (!value || value.companyId !== companyId || value.id !== id || !UUID.test(value.clientId)) throw new Error("Invoice or company changed.");
  invoiceBalance(value);
  return value;
}
/** An owner's reversal of a whole receipt (#1115). The receipt stays in the history and no longer counts as paid. */
export type InvoiceReceiptReversal = { id: string; reason: string; reversedBy: string; reversedAt: string };
export type InvoiceReceipt = { id: string; amountCents: number; currency: string; method: PaymentMethod; recordedAt: string;
  receivedOn:string;reference:string;evidenceNote:string;recordedBy:string;reversal?:InvoiceReceiptReversal|null };
export type InvoiceReceipts = { evidence: "recorded"; receipts: InvoiceReceipt[] } | { evidence: "unverified"; receipts: null };
const receiptLimit = INVOICE_RECEIPT_VERIFICATION_LIMIT;
/** Check the server's receipt history against the invoice on screen. Recorded money only, never bank settlement. */
export function verifiedInvoiceReceipts(value: unknown, invoice: Invoice): InvoiceReceipts {
  invoiceBalance(invoice);
  const changed = () => { throw new Error("Invoice balance changed. Refresh the invoice."); };
  if (!value || typeof value !== "object") throw new Error("Receipt history unavailable. Refresh the invoice.");
  const v = value as { invoiceId?: unknown; companyId?: unknown; currency?: unknown; totalCents?: unknown; paidCents?: unknown;
    evidence?: unknown; receiptCount?: unknown; receipts?: unknown };
  if (v.invoiceId !== invoice.id || v.companyId !== invoice.companyId) throw new Error("Invoice or company changed.");
  if (v.currency !== invoice.currency || v.totalCents !== invoice.totalCents || v.paidCents !== invoice.paidCents) return changed();
  if (v.evidence === "unverified") {
    if (v.receipts !== null || v.receiptCount !== null) throw new Error("Receipt history unavailable. Refresh the invoice.");
    return { evidence: "unverified", receipts: null };
  }
  if (v.evidence !== "recorded" || !Array.isArray(v.receipts) || v.receipts.length > receiptLimit || v.receiptCount !== v.receipts.length)
    throw new Error("Receipt history unavailable. Refresh the invoice.");
  const seen = new Set<string>();
  let sum = 0;
  const receipts = v.receipts.map((raw): InvoiceReceipt => {
    const r = raw as Partial<InvoiceReceipt> | null;
    if (!r || typeof r.id !== "string" || !UUID.test(r.id) || seen.has(r.id) || typeof r.amountCents !== "number" ||
      !money(r.amountCents) || r.amountCents === 0 || r.currency !== invoice.currency ||
      !paymentMethods.includes(r.method as PaymentMethod) || typeof r.recordedAt !== "string" || !Number.isFinite(Date.parse(r.recordedAt)) ||
      !validDateOnly(r.receivedOn) || !validEvidenceText(r.reference,128) || !validEvidenceText(r.evidenceNote,1000) ||
      typeof r.recordedBy !== "string" || !r.recordedBy.trim() || r.recordedBy.length > 255)
      throw new Error("Receipt history unavailable. Refresh the invoice.");
    let reversal: InvoiceReceiptReversal | null = null;
    if (r.reversal !== undefined && r.reversal !== null) {
      const x = r.reversal as Partial<InvoiceReceiptReversal>;
      if (!x || typeof x !== "object" || typeof x.id !== "string" || !UUID.test(x.id) || !validEvidenceText(x.reason,1000) ||
        typeof x.reversedBy !== "string" || !x.reversedBy.trim() || x.reversedBy.length > 255 ||
        typeof x.reversedAt !== "string" || !Number.isFinite(Date.parse(x.reversedAt)) || Date.parse(x.reversedAt) < Date.parse(r.recordedAt))
        throw new Error("Receipt history unavailable. Refresh the invoice.");
      reversal = { id: x.id, reason: x.reason, reversedBy: x.reversedBy, reversedAt: x.reversedAt };
    }
    seen.add(r.id); if (!reversal) sum += r.amountCents;
    return { id: r.id, amountCents: r.amountCents, currency: r.currency, method: r.method as PaymentMethod, recordedAt: r.recordedAt,
      receivedOn:r.receivedOn,reference:r.reference,evidenceNote:r.evidenceNote,recordedBy:r.recordedBy,reversal };
  });
  if (sum !== invoice.paidCents) return changed();
  return { evidence: "recorded", receipts };
}
export type InvoicePaymentInstruction = {method:DirectPaymentMethod;version:number;currency:string;recipientName:string;
  payidValue:string|null;bankBsb:string|null;bankAccountNumber:string|null;paymentTerms:string};
export type VerifiedInvoicePaymentInstructions = {companyId:string;invoiceId:string;
  evidence:"not_issued"|"not_payable"|"paid"|"configured"|"not_configured";methods:readonly InvoicePaymentInstruction[]};
const hasControlCharacters = (value:string) => {
  for (let i=0;i<value.length;i++) {
    const code=value.charCodeAt(i);
    if (code<32||code===127) return true;
  }
  return false;
};
const safeText = (value:unknown,max:number) => typeof value === "string" && value.length <= max && !hasControlCharacters(value);
export function verifiedInvoicePaymentInstructions(value:unknown,invoice:Invoice):VerifiedInvoicePaymentInstructions {
  invoiceBalance(invoice);
  const fail=():never=>{throw new Error("Payment instructions could not be verified for this invoice. Refresh before exporting.");};
  if(!value||typeof value!=="object")return fail();
  const response=value as {companyId?:unknown;invoiceId?:unknown;evidence?:unknown;methods?:unknown};
  const allowed=["not_issued","not_payable","paid","configured","not_configured"];
  if(response.companyId!==invoice.companyId||response.invoiceId!==invoice.id||!allowed.includes(String(response.evidence))||!Array.isArray(response.methods))return fail();
  const methods:InvoicePaymentInstruction[]=[],seen=new Set<string>();
  for(const entry of response.methods){
    if(!entry||typeof entry!=="object")return fail();
    const method=entry as Partial<InvoicePaymentInstruction>;
    if(!directPaymentMethods.includes(method.method as DirectPaymentMethod)||seen.has(String(method.method))||
      !Number.isSafeInteger(method.version)||method.version!<1||method.currency!==invoice.currency||
      !safeText(method.recipientName,200)||!method.recipientName?.trim()||!safeText(method.paymentTerms,2000))return fail();
    if(method.method==="cash"&&(method.payidValue!=null||method.bankBsb!=null||method.bankAccountNumber!=null))return fail();
    if(method.method==="payid"&&(!safeText(method.payidValue,254)||!method.payidValue?.trim()||method.bankBsb!=null||method.bankAccountNumber!=null))return fail();
    if(method.method==="bank_transfer"&&(method.payidValue!=null||typeof method.bankBsb!=="string"||!/^\d{6}$/.test(method.bankBsb)||
      typeof method.bankAccountNumber!=="string"||!/^\d{6,10}$/.test(method.bankAccountNumber)))return fail();
    seen.add(String(method.method));
    methods.push({method:method.method as DirectPaymentMethod,version:method.version!,currency:method.currency!,recipientName:method.recipientName!,
      payidValue:method.payidValue??null,bankBsb:method.bankBsb??null,bankAccountNumber:method.bankAccountNumber??null,paymentTerms:method.paymentTerms!});
  }
  const evidence=response.evidence as VerifiedInvoicePaymentInstructions["evidence"];
  if((evidence==="configured")!==(methods.length>0)||
    (["not_issued","not_payable","paid","not_configured"].includes(evidence)&&methods.length!==0)||
    evidence==="not_issued"&&invoice.status!=="draft"||evidence==="not_payable"&&invoice.status!=="void"||
    evidence==="paid"&&invoice.status!=="paid"||["configured","not_configured"].includes(evidence)&&!["sent","partial","overdue"].includes(invoice.status))return fail();
  return Object.freeze({companyId:invoice.companyId,invoiceId:invoice.id,evidence,methods:Object.freeze(methods)});
}
export type ServicePaymentMethodSetting = {id:string;companyId:string;method:DirectPaymentMethod;version:number;enabled:boolean;currency:"AUD";
  recipientName:string;payidValue:string|null;bankBsb:string|null;bankAccountNumber:string|null;paymentTerms:string;verifiedBy:string;verifiedAt:string};
export function verifiedServicePaymentMethods(value:unknown,companyId:string):ServicePaymentMethodSetting[] {
  const fail=():never=>{throw new Error("Payment settings could not be verified. Refresh before changing them.");};
  if(!value||typeof value!=="object")return fail();
  const response=value as {companyId?:unknown;methods?:unknown};
  if(response.companyId!==companyId||!Array.isArray(response.methods)||response.methods.length>3)return fail();
  const seen=new Set<string>();
  return response.methods.map(entry=>{
    if(!entry||typeof entry!=="object")return fail();
    const method=entry as Partial<ServicePaymentMethodSetting>;
    if(typeof method.id!=="string"||!UUID.test(method.id)||method.companyId!==companyId||
      !directPaymentMethods.includes(method.method as DirectPaymentMethod)||seen.has(String(method.method))||
      !Number.isSafeInteger(method.version)||method.version!<1||typeof method.enabled!=="boolean"||method.currency!=="AUD"||
      !safeText(method.recipientName,200)||!safeText(method.paymentTerms,2000)||!safeText(method.verifiedBy,255)||!method.verifiedBy||
      typeof method.verifiedAt!=="string"||!Number.isFinite(Date.parse(method.verifiedAt)))return fail();
    if(method.method==="cash"&&(method.payidValue!=null||method.bankBsb!=null||method.bankAccountNumber!=null))return fail();
    if(method.method==="payid"&&(method.bankBsb!=null||method.bankAccountNumber!=null||method.enabled&&(!safeText(method.payidValue,254)||!method.payidValue?.trim())))return fail();
    if(method.method==="bank_transfer"&&(method.payidValue!=null||method.enabled&&
      (typeof method.bankBsb!=="string"||!/^\d{6}$/.test(method.bankBsb)||typeof method.bankAccountNumber!=="string"||!/^\d{6,10}$/.test(method.bankAccountNumber))))return fail();
    if(method.enabled&&!method.recipientName.trim())return fail();
    seen.add(String(method.method));
    return {id:method.id,companyId,method:method.method as DirectPaymentMethod,version:method.version!,enabled:method.enabled!,currency:"AUD",
      recipientName:method.recipientName!,payidValue:method.payidValue??null,bankBsb:method.bankBsb??null,
      bankAccountNumber:method.bankAccountNumber??null,paymentTerms:method.paymentTerms!,verifiedBy:method.verifiedBy!,verifiedAt:method.verifiedAt!};
  });
}
export function invoiceExport(i: Invoice, customer: {id:string;companyId:string;name:string}, now = new Date(), receipts: InvoiceReceipt[] | null = null, instructions:readonly InvoicePaymentInstruction[] = []) {
  if (customer.companyId !== i.companyId || customer.id !== i.clientId || typeof customer.name !== "string" || !customer.name.trim())
    throw new Error("Verify the invoice customer before exporting.");
  const balance=invoiceBalance(i);
  if(receipts!==null&&(receipts.some(r=>r.currency!==i.currency||!validDateOnly(r.receivedOn)||!validEvidenceText(r.reference,128)||
    !validEvidenceText(r.evidenceNote,1000)||typeof r.recordedBy!=="string"||!r.recordedBy.trim())||
    receipts.reduce((sum,r)=>sum+(r.reversal?0:r.amountCents),0)!==i.paidCents))
    throw new Error("Receipt history does not match the invoice. Refresh before exporting.");
  const seenMethods=new Set<string>();
  if(!Array.isArray(instructions)||instructions.some(m=>m.currency!==i.currency||!directPaymentMethods.includes(m.method)||seenMethods.has(m.method)||
    !safeText(m.recipientName,200)||!m.recipientName.trim()||!Number.isSafeInteger(m.version)||m.version<1||!safeText(m.paymentTerms,2000)||
    m.method==="cash"&&(m.payidValue!==null||m.bankBsb!==null||m.bankAccountNumber!==null)||
    m.method==="payid"&&(!safeText(m.payidValue,254)||!m.payidValue?.trim()||m.bankBsb!==null||m.bankAccountNumber!==null)||
    m.method==="bank_transfer"&&(m.payidValue!==null||typeof m.bankBsb!=="string"||!/^\d{6}$/.test(m.bankBsb)||typeof m.bankAccountNumber!=="string"||!/^\d{6,10}$/.test(m.bankAccountNumber))))
    throw new Error("Payment instructions do not match the invoice. Refresh before exporting.");
  instructions.forEach(m=>seenMethods.add(m.method));
  const amount=(cents:number)=>i.currency+" "+(cents/100).toFixed(2);
  const date=(v:string|null)=>{if(v===null)return "Not recorded";const d=new Date(v);if(!Number.isFinite(d.getTime()))throw new Error("Invalid invoice date.");return d.toISOString();};
  const name=customer.name.replace(/[\r\n\t]/g," ").trim();
  return [
    i.status==="draft"?"DRAFT SERVICE INVOICE":i.status==="void"?"VOID SERVICE INVOICE":"SERVICE INVOICE — RECORDED DETAILS",
    "Reference: "+i.id,"Customer: "+name,"Currency: "+i.currency,
    "Status: "+(i.status==="sent"?"Issued":i.status),
    "Subtotal: "+amount(i.subtotalCents),"Tax: "+amount(i.taxCents),"Total: "+amount(i.totalCents),
    "Recorded payments: "+amount(i.paidCents),"Outstanding: "+(i.status==="void"?"Not payable":amount(balance)),
    "Due (UTC): "+date(i.dueAt),"Issued (UTC): "+date(i.issuedAt),"Settled (UTC): "+date(i.paidAt),
    ...(receipts===null?["Recorded receipts: not included"]:receipts.length===0?["Recorded receipts: none"]:
      ["Recorded receipts:",...receipts.map(r=>"- "+r.receivedOn+" · "+r.method.replaceAll("_"," ")+" · "+amount(r.amountCents)+" · reference "+r.reference+" · "+r.id+(r.reversal?" · reversed, not counted as paid":""))]),
    "Payment instructions:",
    ...(i.status==="draft"?["Payment methods are captured when the invoice is issued."]:
      i.status==="void"||i.status==="paid"?["No new payment instructions are payable for this invoice."]:
      instructions.length===0?["No direct payment method was captured when this invoice was issued. Contact the business to confirm current instructions."]:
      instructions.flatMap(m=>[
        "- "+m.method.replaceAll("_"," ")+" · expected recipient: "+m.recipientName,
        ...(m.method==="payid"?["  PayID: "+m.payidValue]:[]),
        ...(m.method==="bank_transfer"?["  BSB: "+m.bankBsb!.slice(0,3)+"-"+m.bankBsb!.slice(3),"  Account number: "+m.bankAccountNumber]:[]),
        ...(m.paymentTerms?["  Terms: "+m.paymentTerms]:[]),
        "  Amount due: "+amount(balance),"  Payment reference: "+i.id,
      ])),
    "Exported (UTC): "+now.toISOString(),
    "Manual handoff copy of recorded invoice details. Not proof of delivery or independent bank settlement.",
  ].join("\n")+"\n";
}

type RetryStore = Pick<Storage,"getItem"|"setItem"|"removeItem">;
export function samePayment(a:Payment,b:Payment) {
  return a.idempotencyKey===b.idempotencyKey && a.amountCents===b.amountCents && a.currency===b.currency && a.method===b.method &&
    a.receivedOn===b.receivedOn && a.reference===b.reference && a.evidenceNote===b.evidenceNote && a.confirmedReceived===b.confirmedReceived;
}
// Keep one company/invoice-wide lock and key. Do not erase uncertain receipts
// at sign-out or adopt unowned legacy entries: either can cause duplicate writes.
function ownedPayment(value:string, i:Invoice, actorId:string):Payment {
  const entry=JSON.parse(value) as {version?:unknown;actorId?:unknown;companyId?:unknown;invoiceId?:unknown;payment?:unknown};
  if(!entry||entry.version!==1||entry.actorId!==actorId||entry.companyId!==i.companyId||entry.invoiceId!==i.id)
    throw new Error("A saved payment belongs to another or unverified session. Reconcile with the owner before recording another.");
  return pendingPayment(JSON.stringify(entry.payment),i.currency);
}
function requirePaymentActor(actorId:string) {
  if(typeof actorId!=="string"||!actorId||actorId.length>128||actorId.trim()!==actorId||/\s/.test(actorId))
    throw new Error("Your payment session changed. Reload the workspace.");
}
export function readPaymentJournal(i:Invoice,actorId:string,durable:RetryStore,legacy:RetryStore):Payment|null {
  requirePaymentActor(actorId);
  const key=paymentStorageKey(i.companyId,i.id);
  const current=durable.getItem(key),previous=legacy.getItem(key);
  // Older sessionStorage entries carry no verified actor. Preserve them for manual reconciliation.
  if(previous!==null)throw new Error("An unverified legacy payment is pending. Reconcile the original receipt before recording another.");
  return current===null?null:ownedPayment(current,i,actorId);
}
export function persistPaymentJournal(i:Invoice,actorId:string,p:Payment,durable:RetryStore,legacy:RetryStore) {
  const key=paymentStorageKey(i.companyId,i.id);
  const validated=pendingPayment(JSON.stringify(p),i.currency);
  const existing=readPaymentJournal(i,actorId,durable,legacy);
  if(existing&&!samePayment(existing,validated))throw new Error("Another payment is pending. Refresh and reconcile it first.");
  durable.setItem(key,JSON.stringify({version:1,actorId,companyId:i.companyId,invoiceId:i.id,payment:validated}));
  const saved=readPaymentJournal(i,actorId,durable,legacy);
  if(saved===null||!samePayment(saved,validated))throw new Error("Payment retry could not be saved.");
}
export function clearPaymentJournal(i:Invoice,actorId:string,p:Payment,durable:RetryStore,legacy:RetryStore) {
  const existing=readPaymentJournal(i,actorId,durable,legacy);
  if(!existing||!samePayment(existing,p))throw new Error("Saved payment changed. Refresh before recording another.");
  const key=paymentStorageKey(i.companyId,i.id);
  durable.removeItem(key);
  if(durable.getItem(key)!==null)throw new Error("Saved payment could not be cleared.");
}
export type DefinitivePaymentRefusal = Readonly<{kind:"not_recorded";reason:"balance"|"unverified"|"limit"}>;
export type DefinitivePaymentOutcome = DefinitivePaymentRefusal|Readonly<{kind:"recorded_then_reversed"}>;
// A generic 409 or older history error is not proof of absence. Accept only the
// exact new server marker on known history codes, or the existing typed balance refusal.
export function definitivePaymentRefusal(status:unknown,data:unknown):DefinitivePaymentOutcome|undefined {
  if(status!==409||!data||Object.getPrototypeOf(data)!==Object.prototype)return undefined;
  const body=data as Record<string,unknown>;
  if(typeof body.error!=="string"||!body.error.trim()||!Object.hasOwn(body,"code"))return undefined;
  if(body.code==="RECEIPT_REVERSED"&&Object.hasOwn(body,"paymentOutcome")&&body.paymentOutcome==="recorded_then_reversed")return Object.freeze({kind:"recorded_then_reversed"});
  if(body.code==="PAYMENT_EXCEEDS_BALANCE"&&!Object.hasOwn(body,"paymentOutcome"))
    return Object.freeze({kind:"not_recorded",reason:"balance"});
  if(!Object.hasOwn(body,"paymentOutcome")||body.paymentOutcome!=="not_recorded")return undefined;
  if(body.code==="PAYMENT_LEDGER_UNVERIFIED")return Object.freeze({kind:"not_recorded",reason:"unverified"});
  if(body.code==="PAYMENT_HISTORY_LIMIT")return Object.freeze({kind:"not_recorded",reason:"limit"});
  return undefined;
}
function paymentRefusalWarning(reason:DefinitivePaymentRefusal["reason"]):string {
  if(reason==="limit")return "Payment was not recorded. The receipt history has reached its verification limit. Contact the owner or support before another entry.";
  if(reason==="unverified")return "Payment was not recorded. Ask the owner to reconcile the recorded receipts before another entry.";
  return "Payment was not recorded. Review the updated balance and enter a new amount.";
}
// Caller holds the company/invoice-wide lock and pins the actor on each request.
export async function executePaymentAttempt(i:Invoice,actorId:string,expected:Payment|null,durable:RetryStore,legacy:RetryStore,
  create:()=>Promise<Payment>,send:(p:Payment)=>Promise<string|null|DefinitivePaymentOutcome>) {
  const pending=readPaymentJournal(i,actorId,durable,legacy);
  if(expected&&(!pending||!samePayment(expected,pending)))throw new Error("Pending receipt changed in another tab. Refresh before retrying.");
  if(!expected&&pending)throw new Error("Another payment is pending. Review its details and retry explicitly.");
  const p=pending??await create();
  persistPaymentJournal(i,actorId,p,durable,legacy);
  // The sender classifies only an exact scoped server reply after the locked key lookup.
  // A transport error or ambiguous conflict throws and leaves the journal intact.
  const outcome=await send(p);
  if (typeof outcome!=="string") {
    const warning=outcome?.kind==="recorded_then_reversed"?"The previously recorded receipt was reversed. Review the outstanding balance before recording another.":paymentRefusalWarning(outcome===null?"balance":outcome.reason);
    try {
      clearPaymentJournal(i,actorId,p,durable,legacy);
      return {receiptId:null,warning};
    } catch {
      // The attempt was refused, but never claim its local retry was cleared.
      return {receiptId:null,warning:warning+" The saved retry could not be cleared. Review the saved attempt before proceeding."};
    }
  }
  const receiptId=outcome;
  try {
    clearPaymentJournal(i,actorId,p,durable,legacy);
    return {receiptId,warning:null};
  } catch {
    // The server already confirmed a receipt. Never report that the write failed.
    return {receiptId,warning:"Payment recorded, but the saved retry could not be cleared. Reconcile the receipt before recording another."};
  }
}
export function requireFreshPaymentInvoice(previous:Invoice,current:Invoice) {
  verifiedInvoice(current,previous.companyId,previous.id);
  if(previous.paidCents!==current.paidCents||previous.status!==current.status||previous.totalCents!==current.totalCents||previous.currency!==current.currency)
    throw new Error("Invoice changed. Refresh and review the outstanding balance before recording payment.");
  return current;
}

// Receipt reversal (#1115): an owner cancels one whole receipt recorded in error. Nothing is deleted or refunded.
export function receiptReversalPath(invoiceId: string, paymentId: string) {
  if (!UUID.test(invoiceId) || !UUID.test(paymentId)) throw new Error("Invalid receipt identifier.");
  return invoicesPath + "/" + invoiceId + "/payments/" + paymentId + "/reverse";
}
/** Can this receipt be reversed now? Only a live receipt on an invoice that still counts it as paid. */
export function canReverseReceipt(invoice: Pick<Invoice,"status"|"paidCents">, receipt: Pick<InvoiceReceipt,"amountCents"|"reversal">) {
  return !receipt.reversal && ["partial","paid","overdue"].includes(invoice.status) && invoice.paidCents >= receipt.amountCents;
}
export function receiptReversalPayload(reason: string, idempotencyKey: string, confirmedReversal: boolean) {
  const text = reason.trim();
  if (!validEvidenceText(text, 1000)) throw new Error("Write why this receipt is being reversed (up to 1000 characters).");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey)) throw new Error("Refresh the invoice and try again.");
  if (confirmedReversal !== true) throw new Error("Confirm that this receipt should no longer count as paid.");
  return { idempotencyKey, reason: text, confirmedReversal: true as const };
}
/** Check the server's answer names this invoice and receipt, and the balance went down by the receipt. */
export function verifiedReceiptReversal(value: unknown, invoice: Invoice, receipt: Pick<InvoiceReceipt,"id"|"amountCents">) {
  const v = value as { created?: unknown; reversalId?: unknown; paymentId?: unknown; invoice?: { id?: unknown; companyId?: unknown; paidCents?: unknown } } | null;
  if (!v || typeof v !== "object" || typeof v.reversalId !== "string" || !UUID.test(v.reversalId) || v.paymentId !== receipt.id ||
    !v.invoice || v.invoice.id !== invoice.id || v.invoice.companyId !== invoice.companyId || typeof v.invoice.paidCents !== "number")
    throw new Error("The reversal could not be confirmed. Refresh the invoice before trying again.");
  if (v.created !== false && v.invoice.paidCents !== invoice.paidCents - receipt.amountCents)
    throw new Error("Invoice balance changed. Refresh the invoice.");
  return { reversalId: v.reversalId, replayed: v.created === false };
}
