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
import { invoiceListPath } from "@/lib/business-invoice-form";
import { bookingWindow, bookingOverview, quoteOverview, jobOverview, invoiceOverview, overviewLimits } from "@/lib/business-overview";
import { nameMap, nextUp, todayRows, toneLabel, type TodayTone } from "@/lib/command-glance";
import { servicesPath, type Service } from "@/lib/business-service-form";
import { jobsPath, staffSearchPath, eligibleStaff } from "@/lib/business-job-form";
import { scopedRows } from "@/lib/customer-directory";
import { ArrowRight, BarChart3, CalendarDays, Clock, FileText, Receipt, Wrench } from "lucide-react";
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
const toneDot: Record<TodayTone, string> = { past: "bg-muted-foreground", during: "bg-emerald-500", upcoming: "bg-sky-500", waitlisted: "bg-amber-500" };
function Glance({ label, href, icon: Icon, loading, failed, value, limited, detail }: { label: string; href: string; icon: typeof CalendarDays; loading: boolean; failed: boolean; value: number | undefined; limited: boolean; detail?: ReactNode }) {
  return <Link href={href} className="flex min-h-11 min-w-0 items-start gap-3 rounded-md p-2 hover:bg-muted/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
    <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span className="min-w-0">
      <span className="block text-sm text-muted-foreground">{label}</span>
      {loading ? <span role="status" className="block text-sm text-muted-foreground">Checking…</span>
        : failed || value === undefined ? <span role="alert" className="block text-sm text-muted-foreground">Unavailable</span>
        : <span className="block text-2xl font-semibold tabular-nums">{value}</span>}
      {!loading && !failed && value !== undefined && limited && <span className="block text-xs text-muted-foreground">From recent records only. More may exist.</span>}
      {!loading && !failed && detail}
    </span>
  </Link>;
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
    return { ...bookingOverview(calendars, pages, now), readAt: now };
  } });
  const quotes = useQuery({ ...options, enabled, queryKey: ["business-quotes", companyId, actorId, "overview"], queryFn: async () => quoteOverview(await read<unknown>(quotesPath, scope), companyId) });
  const jobs = useQuery({ ...options, enabled, queryKey: ["business-jobs", companyId, actorId, "overview"], queryFn: async () => jobOverview(await read<unknown>(jobsPath, scope), companyId) });
  const invoices = useQuery({ ...options, enabled, queryKey: ["business-invoices", companyId, actorId, "overview"], queryFn: async () => invoiceOverview(await read<unknown>(invoiceListPath(0), scope), companyId, Date.now()) });
  // Names for the Today schedule. A failed read leaves names unresolved; it never blocks the counts.
  const services = useQuery({ ...options, enabled, queryKey: ["booking-services", companyId, actorId, "overview"], queryFn: async () => scopedRows(await read<Service[]>(servicesPath + "?includeInactive=true", scope), companyId) });
  const staff = useQuery({ ...options, enabled, queryKey: ["booking-staff", companyId, actorId, "overview"], queryFn: async () => eligibleStaff(await read<unknown>(staffSearchPath("", 0), scope), companyId) });
  const busy = [bookings, quotes, jobs, invoices, services, staff].some(query => query.isFetching);
  const b = bookings.data, q = quotes.data, j = jobs.data, i = invoices.data;
  const serviceNames = services.isSuccess ? nameMap(services.data) : null;
  const staffNames = staff.isSuccess ? nameMap(staff.data) : null;
  if (!enabled) return null;
  const bookingsLoading = bookings.isFetching || bookings.isPending;
  const upNext = b ? nextUp(b.next[0], serviceNames, b.readAt) : null;
  const today = b ? todayRows(b.today, b.readAt, { services: serviceNames, staff: staffNames }) : [];
  return <section aria-labelledby="business-overview-title" className="space-y-3" data-testid="business-overview">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 id="business-overview-title" className="text-lg font-semibold">Business overview</h2><p className="text-sm text-muted-foreground">Live records from your current company. This is a bounded overview, not a full financial report.</p></div>
      <Button variant="outline" type="button" disabled={busy} onClick={() => { void bookings.refetch(); void quotes.refetch(); void jobs.refetch(); void invoices.refetch(); void services.refetch(); void staff.refetch(); }}>Refresh overview</Button>
    </div>
    <Card className="space-y-3 p-4" data-testid="command-at-a-glance">
      <h3 className="flex items-center gap-2 font-semibold"><BarChart3 className="h-5 w-5" aria-hidden="true" />At a glance</h3>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.6fr)]">
        <Glance label="Appointments today" href="/app/bookings" icon={CalendarDays} loading={bookingsLoading} failed={bookings.isError} value={b?.todayConfirmed} limited={!!b?.limited} detail={b && b.waitlisted > 0 ? <span className="block text-xs text-muted-foreground">{b.waitlisted} waitlisted this week</span> : undefined} />
        <Glance label="Jobs in progress" href="/app/jobs" icon={Wrench} loading={jobs.isFetching || jobs.isPending} failed={jobs.isError} value={j?.inProgress} limited={!!j?.limited} detail={j ? <span className="block text-xs text-muted-foreground">{j.active} scheduled or in progress</span> : undefined} />
        <Glance label="Quotes pending" href="/app/quotes" icon={FileText} loading={quotes.isFetching || quotes.isPending} failed={quotes.isError} value={q?.sent} limited={!!q?.limited} detail={q ? <span className="block text-xs text-muted-foreground">{q.drafts} drafts</span> : undefined} />
        <Glance label="Invoices due" href="/app/invoices" icon={Receipt} loading={invoices.isFetching || invoices.isPending} failed={invoices.isError} value={i?.unpaid} limited={!!i?.limited} detail={i ? <span className="block text-xs text-muted-foreground">{i.pastDue} past due{i.totals.filter(t => t.outstanding > 0).map(t => " · " + money(t.outstanding, t.currency) + " outstanding").join("")}</span> : undefined} />
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md p-2 lg:border-l lg:pl-4">
          <div className="flex min-w-0 items-start gap-3">
            <Clock className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">Next up</p>
              {bookingsLoading ? <p role="status" className="text-sm text-muted-foreground">Checking…</p>
                : bookings.isError ? <p role="alert" className="text-sm text-muted-foreground">Unavailable</p>
                : upNext ? <><p className="text-sm break-words">{upNext.day} {upNext.time} · {upNext.service} · {upNext.where}</p>{b?.limited && <p className="text-xs text-muted-foreground">From the records read. An earlier booking may exist.</p>}</>
                : <p className="text-sm text-muted-foreground">{b?.limited ? "No confirmed booking found in the next 7 days in the records read. More may exist." : "No confirmed bookings in the next 7 days."}</p>}
            </div>
          </div>
          <Button asChild variant="outline" size="sm"><Link href="/app/bookings">Full schedule <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" /></Link></Button>
        </div>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">About these counts</summary>
        <ul className="mt-1 space-y-1">
          {b && <li>{b.reviewed} bookings reviewed from {b.calendarsReviewed} of {b.calendarsAvailable} calendars (up to 100 records each).{b.limited ? " More records may exist." : ""}</li>}
          {j && <li>{j.reviewed} jobs reviewed.{j.limited ? " More records may exist." : ""}</li>}
          {q && <li>{q.reviewed} quotes reviewed.{q.limited ? " More records may exist." : ""}</li>}
          {i && <li>{i.reviewed} invoices reviewed.{i.limited ? " More records may exist." : ""}{i.totals.map(t => " " + money(t.recordedPaid, t.currency) + " recorded payments.").join("")}</li>}
        </ul>
      </details>
    </Card>
    {import.meta.env.VITE_OPERATIONS_REVIEW_ENABLED==="true"&&<OperationsReview key={companyId+":"+actorId} scope={scope}/>}
    <div className="grid gap-3 lg:grid-cols-2">
      <Card className="space-y-3 p-4">
        <h3 className="font-semibold">Needs attention</h3>
        {busy ? <p role="status" className="text-sm text-muted-foreground">Checking priorities…</p> : <>
          {(!bookings.isError && b && b.waitlisted > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/bookings">{b.waitlisted} waitlisted bookings</Link> in reviewed records</p>}
          {(!quotes.isError && q && q.approvedUnlinked > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/quotes">{q.approvedUnlinked} approved quotes without a linked job</Link></p>}
          {(!invoices.isError && i && i.pastDue > 0) && <p className="text-sm"><Link className="font-medium text-primary underline" href="/app/invoices">{i.pastDue} past-due invoices</Link> in reviewed records</p>}
          {(bookings.isError || quotes.isError || jobs.isError || invoices.isError) ? <p role="status" className="text-sm text-muted-foreground">Some records could not be checked.</p> : b && q && j && i && !b.waitlisted && !q.approvedUnlinked && !i.pastDue ? <p className="text-sm text-muted-foreground">No listed attention items in the reviewed records.</p> : null}
        </>}
      </Card>
      <Card className="space-y-3 p-4" data-testid="command-today">
        <h3 className="flex items-center gap-2 font-semibold"><CalendarDays className="h-5 w-5" aria-hidden="true" />Today</h3>
        {bookingsLoading ? <p role="status" className="text-sm text-muted-foreground">Checking today's bookings…</p>
          : bookings.isError ? <p role="alert" className="text-sm text-muted-foreground">Today's bookings are unavailable. Refresh or open bookings.</p>
          : today.length === 0 ? <p className="text-sm text-muted-foreground">{b?.limited ? "No bookings today in the records read. More may exist." : "No bookings today in the reviewed calendars."}</p>
          : <ul className="divide-y">{today.map(row => <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <time className="w-12 shrink-0 tabular-nums">{row.time}</time>
              <span className={"h-2.5 w-2.5 shrink-0 rounded-full " + toneDot[row.tone]} aria-hidden="true" />
              <span className="sr-only">{toneLabel[row.tone]}</span>
              <span className="min-w-0 flex-1 break-words">{row.service} · {row.where}</span>
              <span className={"shrink-0 " + (row.staff === "Unassigned" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{row.staff}</span>
            </li>)}</ul>}
        {b && b.limited && <p className="text-xs text-muted-foreground">More bookings may exist than the overview reads.</p>}
        {b && today.length > 0 && (services.isError || staff.isError) && <p className="text-xs text-muted-foreground">Some service or staff names could not be loaded.</p>}
        {b && today.length > 0 && <p className="text-xs text-muted-foreground">Dots show the booked time only, not whether a clean has started or finished. Job records show that.</p>}
        {b && today.length > 0 && <p className="text-xs text-muted-foreground">Times are in each calendar's timezone ({[...new Set(today.map(row => row.timezone))].join(", ")}).</p>}
      </Card>
    </div>
  </section>;
}
