import { ArrowRight, CalendarClock, Check, ClipboardCheck, CreditCard, FileText, MessageSquareText, ShieldCheck, Sparkles, Users, Wrench } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { SEOHead } from "@/components/landing/SEOHead";
import { Navbar } from "@/components/landing/Navbar";
import { Footer } from "@/components/landing/Footer";
import { PLATFORM_UI_NAME } from "@shared/brand";
import { useBranding } from "@/components/BrandingProvider";
import { useSeoSettings } from "@/hooks/useSeoSettings";
import { isFirstPartyMarketing, resolveLandingSeo } from "@/lib/landing-seo";

const workflow = [
  { label: "Enquiry", icon: MessageSquareText },
  { label: "Quote", icon: FileText },
  { label: "Booking", icon: CalendarClock },
  { label: "Job", icon: Wrench },
  { label: "Invoice", icon: ClipboardCheck },
  { label: "Payment", icon: CreditCard },
];

const workspaces = [
  { name: "Command", detail: "See the work and decisions that need attention.", icon: Sparkles },
  { name: "Customers", detail: "Keep customer details, assets and service history together.", icon: Users },
  { name: "Sales", detail: "Track enquiries, estimates, quotes and follow-ups.", icon: FileText },
  { name: "Operations", detail: "Coordinate bookings, jobs, staff and quality checks.", icon: CalendarClock },
  { name: "Finance", detail: "Prepare invoices and track payments and overdue accounts.", icon: CreditCard },
  { name: "Intelligence", detail: "Use Smart Tasks, the Assistant and governed Agent Teams.", icon: ShieldCheck },
];

const smartTasks = [
  "Booking reminders",
  "Quote follow-up",
  "Overdue invoice reminders",
  "Job completion checks and invoice preparation",
];

const plans = [
  {
    name: "Free",
    label: "Local-first",
    detail: "Smart Tasks for dependable routine work, with no Titan-hosted AI processing.",
  },
  {
    name: "Assistant",
    label: "Reactive support",
    detail: "An on-demand assistant for questions, drafts and work you choose to confirm.",
  },
  {
    name: "Team",
    label: "Proactive workforce",
    detail: "A governed team of Sales, Operations and Finance agents with approvals and oversight.",
  },
];

export default function LandingPage() {
  const { branding } = useBranding();
  const { hostname, origin } = window.location;
  const { data: seoSettings } = useSeoSettings(!isFirstPartyMarketing(hostname));
  const seo = resolveLandingSeo({ hostname, origin, appName: branding.app_name || PLATFORM_UI_NAME, settings: seoSettings });

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F0F3F6]" data-testid="landing-page">
      <SEOHead {...seo} />

      <Navbar />

      <main>
        <section className="relative overflow-hidden border-b border-[#232A33] px-5 pb-20 pt-32 sm:px-8 sm:pt-40 lg:pb-28">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(76,91,108,0.18),transparent_55%)]" />
          <div className="relative mx-auto grid max-w-7xl items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="max-w-2xl">
              <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#38424F] bg-[#12161B] px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#B9C2CD]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                For every stage of a cleaning business
              </p>
              <h1 className="text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl lg:text-6xl">
                Start, grow and operate a cleaning business — all within one system.
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-8 text-[#AAB4C0]">
                Learn professional cleaning, launch your business, win customers, expand into new services and operate with intelligent assistance.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Button asChild size="lg" className="h-12 rounded-lg bg-[#F0F3F6] px-5 font-semibold text-[#0B0D10] hover:bg-white">
                  <Link href="/start-cleaning-business">Start a cleaning business <ArrowRight className="ml-2 h-4 w-4" /></Link>
                </Button>
                <Button asChild size="lg" variant="outline" className="h-12 rounded-lg border-[#38424F] bg-transparent px-5 text-[#F0F3F6] hover:bg-[#171C22]">
                  <Link href="/cleaning-opportunities">Grow an existing business</Link>
                </Button>
              </div>
              <div className="mt-8 flex flex-wrap gap-x-6 gap-y-3 text-sm text-[#AAB4C0]">
                <span className="inline-flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" />One connected business record</span>
                <span className="inline-flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" />Human approvals for consequential actions</span>
              </div>
            </div>

            <div className="relative">
              <div className="rounded-2xl border border-[#38424F] bg-[#12161B] p-4 shadow-2xl shadow-black/40 sm:p-6">
                <div className="flex items-center justify-between border-b border-[#232A33] pb-4">
                  <div>
                    <p className="text-sm font-semibold text-[#F0F3F6]">One customer journey</p>
                    <p className="mt-1 text-xs text-[#8B95A5]">A connected cleaning service workflow</p>
                  </div>
                  <span className="rounded-md border border-[#38424F] px-2.5 py-1 text-[11px] font-medium text-[#B9C2CD]">Titan Zero</span>
                </div>
                <div id="workflow" className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {workflow.map((step, index) => {
                    const Icon = step.icon;
                    return (
                      <div key={step.label} className="flex min-h-[76px] items-center gap-3 rounded-xl border border-[#232A33] bg-[#0B0D10] px-3 py-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1B222A] text-[#CBD3DC]"><Icon className="h-4 w-4" /></span>
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-[#687382]">0{index + 1}</p>
                          <p className="mt-0.5 text-sm font-medium">{step.label}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-4 rounded-xl border border-[#232A33] bg-[#0B0D10] p-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#8B95A5]">Learn · Launch · Operate · Expand · Automate · Scale</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {["Regular domestic", "Deep cleans", "Bond / end-of-lease", "Commercial"].map((service) => (
                      <span key={service} className="rounded-md border border-[#232A33] bg-[#12161B] px-2.5 py-1.5 text-xs text-[#C1CAD4]">{service}</span>
                    ))}
                  </div>
                </div>
              </div>
              <div className="pointer-events-none absolute -bottom-8 -right-8 -z-10 h-40 w-40 rounded-full bg-slate-500/10 blur-3xl" />
            </div>
          </div>
        </section>

        
        <section className="px-5 pt-14 sm:px-8 lg:pt-18" aria-label="Cleaning services">
          <div className="mx-auto max-w-7xl">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
              <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">Cleaning work, clearly represented</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">From your first service to specialist markets</h2></div>
              <Link href="/cleaning-opportunities" className="inline-flex items-center text-sm font-semibold">Explore service opportunities <ArrowRight className="ml-2 h-4 w-4" /></Link>
            </div>
            <div className="grid gap-3 lg:grid-cols-3">
              {[
                { src: "/images/cleaning/cleaning-residential-sofa.webp", alt: "A cleaning professional deep-cleaning a sofa in a modern living room", label: "Residential and recurring services" },
                { src: "/images/cleaning/cleaning-commercial-office.webp", alt: "A cleaning professional maintaining a polished commercial office lobby", label: "Commercial and office services" },
                { src: "/images/cleaning/cleaning-service-expansion.webp", alt: "A technician cleaning rooftop solar panels as a specialist service", label: "Expand into specialist services" },
              ].map((image) => <figure key={image.src} className="group relative h-56 overflow-hidden rounded-xl border border-[#232A33] bg-[#12161B]">
                <img src={image.src} alt={image.alt} width="1200" height="675" loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
                <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-4 pb-4 pt-12 text-sm font-semibold text-white">{image.label}</figcaption>
              </figure>)}
            </div>
          </div>
        </section>
        <section className="border-y border-[#232A33] bg-[#101317] px-5 py-20 sm:px-8 lg:py-24">
          <div className="mx-auto max-w-7xl">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">Learn · Launch · Operate · Expand · Automate · Scale</p>
            <h2 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">Titan Zero grows with the cleaning business you are building.</h2>
            <p className="mt-4 max-w-3xl leading-7 text-[#AAB4C0]">Start with a skill or a business idea. Keep using the same system as you win customers, build a team, add specialist services and automate routine work.</p>
            <div className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[
                ["Learn", "Develop professional cleaning and business skills.", "/cleaning-academy"],
                ["Launch", "Plan your offer, startup costs, pricing and first customers.", "/start-cleaning-business"],
                ["Operate", "Connect customers, quotes, bookings, jobs, quality and finance.", "/cleaning-business-software"],
                ["Expand", "Assess new services and prepare your team to deliver them.", "/expand-cleaning-business"],
                ["Automate", "Use intelligent assistance and governed workforce roles.", "/ai-for-cleaning-businesses"],
                ["Scale", "Explore specialist services, new teams and customer markets.", "/cleaning-opportunities"],
              ].map(([stage, detail, href]) => <Link key={stage} href={href} className="group rounded-xl border border-[#232A33] bg-[#12161B] p-5 hover:border-[#687382]"><h3 className="font-semibold">{stage}<ArrowRight className="ml-2 inline h-4 w-4 transition-transform group-hover:translate-x-1" /></h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{detail}</p></Link>)}
            </div>
          </div>
        </section>

        <section className="px-5 py-20 sm:px-8 lg:py-24">
          <div className="mx-auto max-w-7xl">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">One workspace, shared records</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">The whole business, organised around the work.</h2>
              <p className="mt-4 leading-7 text-[#AAB4C0]">Move from customer conversations to field work and finance without splitting the business across disconnected tools.</p>
            </div>
            <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {workspaces.map((item) => {
                const Icon = item.icon;
                return (
                  <article key={item.name} className="rounded-xl border border-[#232A33] bg-[#12161B] p-5">
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#38424F] bg-[#171C22] text-[#CBD3DC]"><Icon className="h-4 w-4" /></span>
                    <h3 className="mt-5 text-base font-semibold">{item.name}</h3>
                    <p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{item.detail}</p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section className="border-y border-[#232A33] bg-[#101317] px-5 py-20 sm:px-8 lg:py-24">
          <div className="mx-auto grid max-w-7xl gap-12 lg:grid-cols-[0.9fr_1.1fr] lg:items-start">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">Smart Tasks</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">Routine follow-through, with clear checkpoints.</h2>
              <p className="mt-4 leading-7 text-[#AAB4C0]">Deterministic-first routines keep everyday work moving. Review the record and evidence before anything consequential is confirmed.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {smartTasks.map((task) => (
                <div key={task} className="flex items-start gap-3 rounded-xl border border-[#232A33] bg-[#12161B] p-4">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#1B222A] text-[#CBD3DC]"><Check className="h-4 w-4" /></span>
                  <span className="text-sm font-medium leading-6">{task}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="border-y border-[#232A33] bg-[#101317] px-5 py-20 sm:px-8 lg:py-24">
          <div className="mx-auto grid max-w-7xl gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">WordPress plugin</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">Bring bookings and enquiries into your WordPress site.</h2>
              <p className="mt-4 leading-7 text-[#AAB4C0]">Scheduling &amp; Enquiries Manager gives service businesses local booking forms, calendars, customer records, a client portal and deterministic Smart Tasks. It works independently, with optional connection to Titan Zero.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Link href="/plugins/scheduling-enquiries-manager" className="inline-flex h-11 items-center rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white">Explore the plugin <ArrowRight className="ml-2 h-4 w-4" /></Link>
                <Link href="/plugins/scheduling-enquiries-manager/free" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">See what is free</Link>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <article className="rounded-xl border border-[#232A33] bg-[#12161B] p-5"><h3 className="font-semibold">Local by default</h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">Bookings and customer records stay in WordPress unless an administrator enables a disclosed external service.</p></article>
              <article className="rounded-xl border border-[#232A33] bg-[#12161B] p-5"><h3 className="font-semibold">Optional connected plans</h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">Assistant and Team are Titan Zero capabilities, not separate paid plugin downloads. One Titan Zero subscription connects managed AI across the native platform and your connected WordPress workflow.</p></article>
            </div>
          </div>
        </section>

        <section className="px-5 py-20 sm:px-8 lg:py-24">
          <div className="mx-auto max-w-7xl">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">Choose how much assistance you want</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">A clear path from helpful tasks to a governed AI team.</h2>
              <p className="mt-4 leading-7 text-[#AAB4C0]">Free stays useful on its own. Paid tiers add assistance and proactive coordination, with business-level budgets and limits.</p>
            </div>
            <div className="mt-10 grid gap-4 lg:grid-cols-3">
              {plans.map((plan) => (
                <article key={plan.name} className="rounded-xl border border-[#232A33] bg-[#12161B] p-6">
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8B95A5]">{plan.label}</p>
                  <h3 className="mt-3 text-2xl font-semibold">{plan.name}</h3>
                  <p className="mt-3 min-h-[72px] text-sm leading-6 text-[#AAB4C0]">{plan.detail}</p>
                  <div className="mt-5 h-px bg-[#232A33]" />
                  <p className="mt-4 text-xs leading-5 text-[#8B95A5]">AI actions stay scoped to your business permissions and configured usage limits.</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="border-y border-[#232A33] bg-[#101317] px-5 py-16 sm:px-8 lg:py-20">
          <div className="mx-auto max-w-7xl">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">For cleaning businesses</p>
            <h2 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight">Training, business launch and operations for cleaning services.</h2>
            <p className="mt-4 max-w-2xl leading-7 text-[#AAB4C0]">Explore cleaning-focused guidance on service scope, job costing, checklists, recurring work, route planning and customer follow-up.</p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link href="/cleaning" className="inline-flex h-11 items-center rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white">Browse cleaning guides <ArrowRight className="ml-2 h-4 w-4" /></Link>
              <Link href="/cleaning/quoting" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Cleaning quote guide</Link>
              <Link href="/cleaning/job-costing" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Job costing guide</Link>
              <Link href="/cleaning/training" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Staff training and AI knowledge</Link>
              <Link href="/cleaning/tools" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Cleaning business tools</Link>
            </div>
          </div>
        </section>

        <section className="px-5 pb-20 sm:px-8 lg:pb-24">
          <div className="mx-auto flex max-w-7xl flex-col gap-8 rounded-2xl border border-[#38424F] bg-[#12161B] p-7 sm:p-10 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">A practical start</p>
              <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">Build your next stage with Titan Zero.</h2>
              <p className="mt-3 leading-7 text-[#AAB4C0]">Build your cleaning business from the first service choice through to a trained team and connected daily operations.</p>
            </div>
            <Button asChild size="lg" className="h-12 shrink-0 rounded-lg bg-[#F0F3F6] px-5 font-semibold text-[#0B0D10] hover:bg-white">
              <Link href="/start-cleaning-business">Choose your pathway <ArrowRight className="ml-2 h-4 w-4" /></Link>
            </Button>
          </div>
        </section>
      </main>

      
        <section className="border-t border-[#232A33] bg-[#101317] px-5 py-16 sm:px-8 lg:py-20">
          <div className="mx-auto max-w-7xl">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">What happens between the stages</p>
            <h2 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight">A connected service record gives every team a clearer next step.</h2>
            <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[
                ["Enquiry", "Record what the customer needs, the site details and the next conversation."],
                ["Estimate and quote", "Set the service scope, options, inclusions and conditions."],
                ["Booking and assignment", "Schedule accepted work and keep job instructions with the visit."],
                ["Completion and quality", "Review completion details and evidence before moving forward."],
                ["Invoice and payment", "Prepare the invoice from approved work and record payment status."],
                ["Retention", "Keep service and customer history available for appropriate follow-up."],
              ].map(([step, description]) => <article key={step} className="rounded-xl border border-[#232A33] bg-[#12161B] p-5"><h3 className="font-semibold">{step}</h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{description}</p></article>)}
            </div>
            <div className="mt-6 flex flex-wrap gap-5 text-sm font-semibold">
              <Link href="/features" className="inline-flex items-center">View platform features <ArrowRight className="ml-2 h-4 w-4" /></Link>
              <Link href="/pricing" className="inline-flex items-center">Compare plans <ArrowRight className="ml-2 h-4 w-4" /></Link>
            </div>
          </div>
        </section>
      <Footer />
    </div>
  );
}
