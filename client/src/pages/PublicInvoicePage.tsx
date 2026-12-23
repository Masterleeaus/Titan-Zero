/**
 * /invoice-view/:companyId/:token (#1115). A customer's read-only view of one issued invoice and
 * how to pay the business directly. No sign-in: the link is the credential, so the request carries
 * no account headers or cookies. Nothing here records or confirms a payment.
 */
import { useQuery } from "@tanstack/react-query";
import { useParams } from "wouter";
import { Card } from "@/components/ui/card";
import { customerInvoiceApiPath, verifiedCustomerInvoice, customerMoney, formatBsb, type CustomerInvoiceView, type CustomerPaymentMethod } from "@/lib/public-invoice-view";

const statusText: Record<CustomerInvoiceView["status"], string> = {
  sent: "Awaiting payment", partial: "Part paid", overdue: "Overdue", paid: "Paid in full", void: "Cancelled",
};
const day = (s: string | null) => s ? new Date(s).toLocaleDateString() : "—";

function Method({ m, invoice }: { m: CustomerPaymentMethod; invoice: CustomerInvoiceView }) {
  const amount = customerMoney(invoice.balanceCents, invoice.currency);
  return <section className="space-y-1 rounded border p-3 text-sm">
    {m.method === "payid" && <><h3 className="font-semibold">PayID</h3>
      <p>PayID: <span className="break-all font-mono">{m.payidValue}</span></p></>}
    {m.method === "bank_transfer" && <><h3 className="font-semibold">Bank transfer</h3>
      <p>BSB: <span className="font-mono">{formatBsb(m.bankBsb ?? "")}</span> · Account: <span className="font-mono">{m.bankAccountNumber}</span></p></>}
    {m.method === "cash" && <h3 className="font-semibold">Cash</h3>}
    <p>Pay to: {m.recipientName}</p>
    {m.method !== "cash" && <p>Amount: {amount} · Reference: <span className="break-all font-mono">{invoice.reference}</span></p>}
    {m.method === "cash" && <p>Pay {amount} in person and ask for a receipt.</p>}
    {m.paymentTerms.trim() && <p className="whitespace-pre-line text-muted-foreground">{m.paymentTerms}</p>}
  </section>;
}

export default function PublicInvoicePage() {
  const params = useParams<{ companyId?: string; token?: string }>();
  const companyId = params?.companyId ?? "", token = params?.token ?? "";
  const view = useQuery({
    queryKey: ["customer-invoice-view", companyId, token],
    retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const response = await fetch(customerInvoiceApiPath(companyId, token), { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal });
      const body = await response.json().catch(() => null) as { data?: unknown; error?: string } | null;
      if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "This invoice link is not available.");
      return verifiedCustomerInvoice(body?.data);
    },
  });
  const i = view.isError ? undefined : view.data;
  return <main className="mx-auto max-w-xl space-y-4 p-4 md:p-8">
    {view.isPending && <p role="status">Loading invoice…</p>}
    {view.error && <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{view.error instanceof Error ? view.error.message : "This invoice link is not available."}</p>}
    {i && <Card className="space-y-4 p-4 md:p-6">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">Invoice from</p>
        <h1 className="text-2xl font-semibold">{i.businessName}</h1>
        <p className="break-all text-xs text-muted-foreground">Reference {i.reference}</p>
        <p className="font-medium">{statusText[i.status]}</p>
      </header>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt>Subtotal</dt><dd>{customerMoney(i.subtotalCents, i.currency)}</dd>
        <dt>Tax</dt><dd>{customerMoney(i.taxCents, i.currency)}</dd>
        <dt>Total</dt><dd>{customerMoney(i.totalCents, i.currency)}</dd>
        <dt>Paid so far</dt><dd>{customerMoney(i.paidCents, i.currency)}</dd>
        <dt>Amount due</dt><dd className="font-semibold">{i.status === "void" ? "Nothing to pay" : customerMoney(i.balanceCents, i.currency)}</dd>
        <dt>Due date</dt><dd>{day(i.dueAt)}</dd>
        <dt>Issued</dt><dd>{day(i.issuedAt)}</dd>
      </dl>
      {i.status === "paid" && <p role="status" className="text-sm">This invoice has been paid in full. Thank you.</p>}
      {i.status === "void" && <p role="status" className="text-sm">This invoice was cancelled by the business. Please don't pay it.</p>}
      {i.payment.evidence === "configured" && <div className="space-y-2">
        <h2 className="text-lg font-semibold">How to pay</h2>
        <p className="text-sm text-muted-foreground">Pay the business directly. Use the reference so they can match your payment. Your bank may charge its own fees.</p>
        {i.payment.methods.map(m => <Method key={m.method} m={m} invoice={i}/>)}
      </div>}
      {i.payment.evidence === "not_configured" && <p className="text-sm">Contact {i.businessName} for payment details.</p>}
      <p className="text-xs text-muted-foreground">Payments show here once the business has checked and recorded them. This page can't take or confirm a payment. Link valid until {day(i.linkExpiresAt)}.</p>
    </Card>}
  </main>;
}
