import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AuthStorage } from "@/lib/auth-storage";
import { apiRequest } from "@/lib/queryClient";
import { workspaceActorId } from "@/lib/workspace-company-request";
import { bookingBase, calendarRows, listPath, type Calendar, type Booking } from "@/lib/business-booking-form";
import { quotesPath } from "@/lib/business-quote-form";
import { jobsPath } from "@/lib/business-job-form";
import { invoiceListPath } from "@/lib/business-invoice-form";
import { bookingWindow, bookingOverview, quoteOverview, jobOverview, invoiceOverview, overviewLimits } from "@/lib/business-overview";
import OperationsReview from "@/components/operations-review/OperationsReview";

type Scope = { companyId: string; actorId: string };
function currentScope(scope: Scope) {
  try { return !AuthStorage.isSessionTimedOut() && workspaceActorId(AuthStorage.getAuthHeader(), scope.companyId) === scope.actorId; }
  catch { return false; }
}
async function read<T>(path: string, scope: Scope): Promise<T> {
  if (!currentScope(scope)) throw Error("Company access changed.");
  const response = await apiRequest("GET", path, undefined, { expectedCompanyId: scope.companyId, expectedActorId: scope.actorId });
  const body = await response.json();
  if (!currentScope(scope)) throw Error("Company access changed.");
  if (!body || typeof body !== "object" || !Array.isArray(body.data)) throw Error("Business records unavailable.");
  return body.data as T;
}
const options = { staleTime: 0, gcTime: 0, retry: false, refetchOnMount: "always", refetchOnWindowFocus: true } as const;
function Coverage({ reviewed, limited, noun }: { reviewed: number; limited: boolean; noun: string }) {
  return <p className="text-xs text-muted-foreground">{reviewed} {noun} reviewed.{limited ? " More records may exist." : ""}</p>;
}
function MetricCard({ title, href, loading, failed, children }: { title: string; href: string; loading: boolean; failed: boolean; children: ReactNode }) {
  return <Card className="min-w-0 space-y-2 p-4">
    <h3 className="text-sm font-semibold">{title}</h3>
    {loading ? <p role="status" className="text-sm text-muted-foreground">Checking records…</p> : failed ? <p role="alert" className="text-sm text-muted-foreground">Unavailable. Refresh or open the workspace.</p> : children}
    <Link href={href} className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Open {title.toLowerCase()}</Link>
  </Card>;
}
function money(value: number, currency: string) {
  return currency + " " + (value / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function BusinessOverview(scope: Scope) {
  const enabled = currentScope(scope);
  const { companyId, actorId } = scope;
  const bookings = useQuery({ ...options, enabled, queryKey: ["booking-list", companyId, actorId, "overview"], queryFn: async () => {
    const now = Date.now(), window = bookingWindow(now);
    const calendars = calendarRows(await read<Calendar[]>(bookingBase + "/calendars", scope));
    const pages = await Promise.all(calendars.slice(0, overviewLimits.calendars).map(async calendar => ({
      calendarId: calendar.id, rows: await read<Booking[]>(listPath(calendar.id, window.fromDay, window.toDay, 0), scope),
    })));
    return bookingOverview(calendars, pages, now);
  } });
  const quotes = useQuery({ ...options, enabled, queryKey: ["business-quotes", companyId, actorId, "overview"], queryFn: async () => quoteOverview(await read<unknown>(quotesPath, scope), companyId) });
  const jobs = useQuery({ ...options, enabled, queryKey: ["business-jobs", companyId, actorId, "overview"], queryFn: async () => jobOverview(await read<unknown>(jobsPath, scope), companyId) });
  const invoices = useQuery({ ...options, enabled, queryKey: ["business-invoices", companyId, actorId, "overview"], queryFn: async () => invoiceOverview(await read<unknown>(invoiceListPath(0), scope), companyId, Date.now()) });
  const busy = [bookings, quotes, jobs, invoices].some(query => query.isFetching);
  const b = bookings.data, q = quotes.data, j = jobs.data, i = invoices.data;
  if (!enabled) return null;
  return <section aria-labelledby="business-overview-title" className="space-y-3" data-testid="business-overview">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 id="business-overview-title" className="text-lg font-semibold">Business overview</h2><p className="text-sm text-muted-foreground">Live records from your current company. This is a bounded overview, not a full financial report.</p></div>
      <Button variant="outline" type="button" disabled={busy} onClick={() => { void bookings.refetch(); void quotes.refetch(); void jobs.refetch(); void invoices.refetch(); }}>Refresh overview</Button>
    </div>
    {import.meta.env.VITE_OPERATIONS_REVIEW_ENABLED==="true"&&<OperationsReview key={companyId+":"+actorId} scope={scope}/>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <MetricCard title="Bookings" href="/app/bookings" loading={bookings.isFetching || bookings.isPending} failed={bookings.isError}>
        {b && <><p className="text-2xl font-semibold tabular-nums">{b.confirmed}</p><p className="text-sm">Confirmed in the next 7 days</p><p className="text-sm">{b.waitlisted} waitlisted</p><Coverage reviewed={b.reviewed} limited={b.limited} noun="bookings"/><p className="text-xs text-muted-foreground">{b.calendarsReviewed} of {b.calendarsAvailable} available calendars checked (up to 100 records each).</p></>}
      </MetricCard>
      <MetricCard title="Quotes" href="/app/quotes" loading={quotes.isFetching || quotes.isPending} failed={quotes.isError}>
        {q && <><p className="text-2xl font-semibold tabular-nums">{q.sent}</p><p className="text-sm">Sent quotes in recent records</p><p className="text-sm">{q.drafts} drafts · {q.approvedUnlinked} approved without linked jobs</p><Coverage reviewed={q.reviewed} limited={q.limited} noun="quotes"/></>}
      </MetricCard>
      <MetricCard title="Jobs" href="/app/jobs" loading={jobs.isFetching || jobs.isPending} failed={jobs.isError}>
        {j && <><p className="text-2xl font-semibold tabular-nums">{j.active}</p><p className="text-sm">Scheduled or in-progress jobs</p><p className="text-sm">{j.inProgress} in progress · {j.drafts} drafts</p><Coverage reviewed={j.reviewed} limited={j.limited} noun="jobs"/></>}
      </MetricCard>
      <MetricCard title="Invoices" href="/app/invoices" loading={invoices.isFetching || invoices.isPending} failed={invoices.isError}>
        {i && <><p className="text-2xl font-semibold tabular-nums">{i.unpaid}</p><p className="text-sm">Unpaid issued invoices</p><p className="text-sm">{i.pastDue} past due · {i.drafts} drafts</p><Coverage reviewed={i.reviewed} limited={i.limited} noun="invoices"/>{i.totals.map(total => <div key={total.currency} className="border-t pt-2 text-sm break-words"><p>{money(total.outstanding, total.currency)} outstanding</p><p className="text-xs text-muted-foreground">{money(total.recordedPaid, total.currency)} recorded payments on reviewed invoices</p></div>)}</>}
      </MetricCard>
    </div>
    <Card className="space-y-3 p-4">
      <h3 className="font-semibold">Needs attention</h3>
      {busy ? <p role="status" className="text-sm text-muted-foreground">Checking priorities…</p> : <>
        {(!bookings.isError && b && b.waitlisted > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/bookings">{b.waitlisted} waitlisted bookings</Link> in reviewed records</p>}
        {(!quotes.isError && q && q.approvedUnlinked > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/quotes">{q.approvedUnlinked} approved quotes without a linked job</Link></p>}
        {(!invoices.isError && i && i.pastDue > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/invoices">{i.pastDue} past-due invoices</Link> in reviewed records</p>}
        {(bookings.isError || quotes.isError || jobs.isError || invoices.isError) ? <p role="status" className="text-sm text-muted-foreground">Some records could not be checked.</p> : b && q && j && i && !b.waitlisted && !q.approvedUnlinked && !i.pastDue ? <p className="text-sm text-muted-foreground">No listed attention items in the reviewed records.</p> : null}
      </>}
      {!bookings.isFetching && !bookings.isError && b && b.next.length > 0 && <div className="border-t pt-3"><h4 className="text-sm font-semibold">Next confirmed bookings from reviewed calendars</h4><ul className="mt-2 space-y-2">{b.next.map(item => <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm"><span className="break-words">{item.calendar}</span><time dateTime={item.startsAt}>{new Intl.DateTimeFormat(undefined, { timeZone: item.timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(item.startsAt))} ({item.timezone})</time></li>)}</ul></div>}
    </Card>
  </section>;
}
