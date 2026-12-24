import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { ArrowLeft, ArrowRight, Printer, RotateCcw } from "lucide-react";
import { Navbar } from "@/components/landing/Navbar";
import { Footer } from "@/components/landing/Footer";
import { SEOHead } from "@/components/landing/SEOHead";
import { isUnapprovedPluginMarketingPath } from "@shared/public-plugin-pages";

type Service = {
  slug: string;
  name: string;
  summary: string;
  unit: string;
  prompts: string[];
  tasks: string[];
  boundary: string;
};

export const cleaningServices: Service[] = [
  { slug: "residential", name: "Residential cleaning", summary: "Plan routine and one-off home cleaning around room count, condition, access and requested extras.", unit: "rooms", prompts: ["Bedrooms and bathrooms", "Kitchen and living areas", "Pets, access and customer priorities"], tasks: ["Confirm service scope and customer priorities", "Dust reachable surfaces and agreed touchpoints", "Clean agreed kitchen and bathroom areas", "Complete floors and record exceptions"], boundary: "Confirm access, customer instructions and the agreed service scope before work." },
  { slug: "commercial-office", name: "Commercial and office cleaning", summary: "Plan office work by zones, workstations, washrooms, waste points and access windows.", unit: "zones", prompts: ["Workstations and shared spaces", "Washrooms and staff kitchens", "Security, alarm and access instructions"], tasks: ["Confirm site induction and access requirements", "Service agreed workstations and shared touchpoints", "Clean washrooms and kitchens in scope", "Complete floors, waste and close-out checks"], boundary: "Follow the site induction, security requirements and approved workplace procedures." },
  { slug: "bond-end-of-lease", name: "Bond and end-of-lease cleaning", summary: "Build a detailed turnover scope by room, fixture, condition and requested add-on.", unit: "rooms", prompts: ["Room and fixture count", "Oven, windows and other extras", "Inspection checklist or agent scope"], tasks: ["Walk the agreed room-by-room scope", "Complete kitchen and bathroom items in scope", "Record exclusions and pre-existing defects", "Check finished rooms against the agreed list"], boundary: "Describe the booked scope clearly; do not promise an inspection or bond outcome." },
  { slug: "post-construction", name: "Post-construction cleaning", summary: "Organise staged cleaning after building work, with dust, access and handover details recorded.", unit: "areas", prompts: ["Construction stage and handover date", "Surface types and remaining trades", "Dust, debris and access conditions"], tasks: ["Confirm site handover and work-area release", "Record visible debris and excluded trade waste", "Clean agreed surfaces using approved methods", "Complete a final area and exception review"], boundary: "Stop and escalate unidentified hazardous materials, unsafe access or areas still under construction." },
  { slug: "construction-site-clean-up", name: "Construction-site clean-up", summary: "Scope site clean-up by work zone, material type, waste handling and induction requirements.", unit: "work zones", prompts: ["Site zones and current stage", "Waste streams and disposal instructions", "Induction, PPE and restricted areas"], tasks: ["Complete the site induction and confirm boundaries", "Separate only materials covered by the work order", "Clean released areas and agreed touchpoints", "Record hazards, blocked areas and handover status"], boundary: "Do not handle unknown substances, sharps or hazardous waste; follow site controls and escalate." },
  { slug: "strata-common-areas", name: "Strata and common-area cleaning", summary: "Schedule shared areas, repeat tasks and site-specific access across a strata property.", unit: "common areas", prompts: ["Lobbies, lifts and stairwells", "Bin rooms and shared facilities", "Resident notices and access windows"], tasks: ["Check the property-specific schedule", "Service agreed entry and shared areas", "Record access problems and maintenance defects", "Confirm completion and notify the authorised contact"], boundary: "Respect resident privacy and follow property access and communication rules." },
  { slug: "hard-floor-care", name: "Hard-floor care", summary: "Scope floor area, material, condition and finish requirements before selecting an approved method.", unit: "square metres", prompts: ["Floor material and finish", "Wear, soil and visible damage", "Drying time and pedestrian access"], tasks: ["Identify and record the floor type", "Protect adjacent areas and manage access", "Use the approved method for the specified surface", "Inspect finish and record any damage or variation"], boundary: "Use manufacturer-approved products and methods; test suitability and escalate uncertain surfaces." },
  { slug: "carpet-upholstery", name: "Carpet and upholstery cleaning", summary: "Plan textile cleaning by area, material, condition, access and drying requirements.", unit: "items or areas", prompts: ["Carpeted areas or upholstery items", "Fibre, condition and customer concerns", "Stain notes, access and drying window"], tasks: ["Identify items and record visible condition", "Confirm the agreed treatment and exclusions", "Protect the area and follow approved textile method", "Review result and communicate drying instructions"], boundary: "Do not guarantee stain removal; follow textile and product guidance and escalate unknown fibres." },
  { slug: "window-cleaning", name: "Window cleaning", summary: "Plan panes and access by height, location, method and site restrictions.", unit: "panes or sections", prompts: ["Pane count and internal/external scope", "Height, access and obstructions", "Water access and customer time window"], tasks: ["Confirm pane scope and safe access method", "Protect occupants and nearby property", "Clean only from approved safe work positions", "Inspect glass and record inaccessible panes"], boundary: "All-height work requires appropriate training, equipment and compliant access controls; do not improvise." },
  { slug: "pressure-cleaning", name: "Pressure cleaning", summary: "Estimate surface area and setup needs while recording drainage, surroundings and access.", unit: "square metres", prompts: ["Surface type and approximate area", "Soiling, nearby finishes and drainage", "Water access and work-area exclusion"], tasks: ["Confirm the surface and agreed pressure-cleaning scope", "Protect nearby people, property and vulnerable finishes", "Manage runoff according to site requirements", "Inspect the surface and record any excluded areas"], boundary: "Use surface-appropriate settings and controls; avoid unsafe elevated access and uncontrolled runoff." },
  { slug: "roof-soft-washing", name: "Roof soft washing", summary: "Scope roof work by area, access, slope, runoff and property protection requirements.", unit: "roof sections", prompts: ["Roof area, pitch and material", "Access method and weather conditions", "Runoff path and surrounding planting"], tasks: ["Confirm access plan and weather suitability", "Protect agreed surrounding areas", "Apply only an approved roof-care method", "Check runoff controls and document completion"], boundary: "Use trained personnel and approved access controls; stop when roof access or weather is unsafe." },
  { slug: "solar-panel-cleaning", name: "Solar-panel cleaning", summary: "Plan array access, panel count, manufacturer guidance and site electrical boundaries.", unit: "panels", prompts: ["Panel count and array layout", "Ground, roof or platform access", "Manufacturer instructions and water access"], tasks: ["Confirm the approved panel-care instructions", "Check safe access and weather conditions", "Clean only within the authorised work scope", "Record inaccessible panels and visible defects"], boundary: "Do not open or alter electrical equipment; use approved methods and qualified access controls." },
  { slug: "healthcare-ndis-cleaning", name: "Healthcare cleaning, including NDIS homes", summary: "Coordinate a respectful cleaning visit around the agreed care plan, privacy and site protocols.", unit: "rooms or areas", prompts: ["Client preferences and consent", "Care-plan instructions and priority areas", "Site infection-control and waste procedures"], tasks: ["Confirm consent and visit instructions with the authorised person", "Protect privacy and keep belongings undisturbed", "Follow the site's approved cleaning sequence", "Record completion and escalate any concern through the agreed contact"], boundary: "Follow current site protocols and the person's agreed support instructions; do not make clinical decisions." },
  { slug: "medical-equipment-external", name: "Medical-equipment cleaning (external surfaces)", summary: "Plan external-surface cleaning using the equipment owner's instructions and approved materials.", unit: "equipment items", prompts: ["Equipment type and responsible contact", "Manufacturer-approved external cleaning instructions", "Operating state and access restrictions"], tasks: ["Confirm written or site-approved instructions", "Clean external surfaces only within the agreed scope", "Avoid controls, ports and restricted components", "Record completed items and report visible damage"], boundary: "External surfaces only. Do not open, service, disconnect or modify medical equipment." },
  { slug: "short-stay-turnover", name: "Short-stay turnover cleaning", summary: "Coordinate a time-bound guest turnover with rooms, linen, replenishment and exception records.", unit: "rooms", prompts: ["Checkout and next check-in times", "Bedrooms, bathrooms and linen plan", "Restock list and property-specific notes"], tasks: ["Confirm access and turnover deadline", "Reset agreed rooms and linen", "Restock the supplied items on the property list", "Photograph or record exceptions for the authorised host"], boundary: "Report lost property, damage and missing supplies; do not discard customer belongings." },
  { slug: "car-detailing", name: "Car detailing", summary: "Scope vehicle class, interior and exterior work, condition and selected detailing extras.", unit: "vehicles", prompts: ["Vehicle class and agreed service level", "Interior, exterior and optional extras", "Customer belongings and vehicle access"], tasks: ["Record vehicle condition and agreed scope", "Protect customer belongings and sensitive finishes", "Complete selected interior and exterior tasks", "Inspect the vehicle and report pre-existing or found damage"], boundary: "Use vehicle- and finish-appropriate products; follow site rules for wastewater and access." },
  { slug: "appliance-cleaning", name: "Appliance cleaning (external and accessible parts)", summary: "Plan external and accessible-part cleaning around appliance type and manufacturer instructions.", unit: "appliances", prompts: ["Appliance type and count", "Accessible areas included in the service", "Manufacturer instructions and site access"], tasks: ["Confirm appliance identity and agreed scope", "Follow manufacturer instructions for accessible cleaning", "Protect controls, connections and surrounding surfaces", "Record condition and any inaccessible areas"], boundary: "External and accessible parts only; do not open sealed sections or undertake repairs." },
  { slug: "stone-terrazzo-care", name: "Stone and terrazzo care and restoration", summary: "Assess surface type, area, finish and condition before agreeing a care or restoration scope.", unit: "square metres", prompts: ["Stone or terrazzo type if known", "Finish, wear and visible damage", "Test area, access and customer expectations"], tasks: ["Record surface type and existing condition", "Confirm approved treatment and test requirements", "Protect surrounding materials and control access", "Review finish and document any variation"], boundary: "Use specialist-approved methods; do not apply an unverified chemical or promise restoration results." },
  { slug: "garden-maintenance", name: "Garden maintenance and clean-ups", summary: "Plan garden areas, tasks, green waste and access for recurring maintenance or a clean-up.", unit: "garden areas", prompts: ["Garden zones and task list", "Green waste volume and removal plan", "Water, access and property restrictions"], tasks: ["Confirm the area boundaries and requested work", "Complete agreed garden tidy and maintenance tasks", "Separate and handle green waste as agreed", "Record damaged items, access issues and follow-up needs"], boundary: "Do not handle unknown chemicals or unsafe equipment; follow local disposal and site requirements." },
  { slug: "real-estate-portfolio", name: "Real-estate portfolio management", summary: "Coordinate cleaning scopes and turnover schedules across multiple managed properties.", unit: "properties", prompts: ["Property list and service cadence", "Access contacts and key instructions", "Inspection dates and turnover priorities"], tasks: ["Confirm property-specific scope and access", "Assign visits by deadline and service area", "Record completion and exceptions per property", "Send an organised portfolio status summary"], boundary: "Share property and tenant information only with authorised contacts." },
  { slug: "pool-spa-servicing", name: "Pool and spa servicing", summary: "Plan routine pool or spa service tasks and record site-specific equipment and water-care instructions.", unit: "pools or spas", prompts: ["Pool or spa type and service scope", "Owner-approved water and equipment instructions", "Access, safety and chemical storage requirements"], tasks: ["Confirm the service plan and access conditions", "Complete the agreed cleaning and observation tasks", "Record readings or actions only within staff training and scope", "Report faults and escalate out-of-range concerns"], boundary: "Follow current product labels and site procedures; chemical adjustments require appropriate training and authority." },
  { slug: "pond-water-feature", name: "Pond and water-feature maintenance", summary: "Schedule debris removal and routine care around the feature type, plants and filtration setup.", unit: "features", prompts: ["Pond or feature type and size", "Plants, livestock and filtration notes", "Access, debris handling and owner instructions"], tasks: ["Review owner instructions and visible conditions", "Remove agreed debris without disturbing protected areas", "Check visible filtration items within the service scope", "Record concerns and notify the authorised contact"], boundary: "Protect plants and livestock; do not add treatments or alter equipment outside the approved plan." },
  { slug: "aquarium-maintenance", name: "Aquarium maintenance", summary: "Plan aquarium visits around tank type, owner instructions, livestock and agreed maintenance tasks.", unit: "aquariums", prompts: ["Tank type and size", "Owner care plan and livestock notes", "Equipment and maintenance tasks in scope"], tasks: ["Confirm the aquarium-specific care plan", "Complete only the agreed routine maintenance", "Keep livestock and equipment within the documented care method", "Record observations and escalate concerns to the owner"], boundary: "Follow the established care plan; do not introduce treatments, livestock or equipment changes without owner authority." },
];

const money = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number.isFinite(n) ? n : 0);
const num = (value: string) => Number(value) || 0;

function Shell({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const [location] = useLocation();
  const unapprovedPath = isUnapprovedPluginMarketingPath(location);
  return <div className="min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
    <SEOHead title={title + " | Titan Zero"} description={description} canonicalUrl={unapprovedPath ? undefined : "https://titanzero.io" + location} ogImage="https://titanzero.io/images/titan-zero-commercial.webp" ogSiteName="Titan Zero" noIndex={unapprovedPath} noFollow={unapprovedPath} keywords={["cleaning business tools", "cleaning operations", "Titan Zero"]} />
    <Navbar />
    <main className="px-5 pb-20 pt-32 sm:px-8 sm:pt-40">
      <div className="mx-auto max-w-7xl">
        <Link href="/cleaning/tools" className="mb-7 inline-flex items-center gap-2 text-sm text-[#AAB4C0] hover:text-white"><ArrowLeft className="h-4 w-4" /> All cleaning tools</Link>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">Cleaning business workspace</p>
        <h1 className="mt-3 max-w-4xl text-4xl font-semibold tracking-tight sm:text-5xl">{title}</h1>
        <p className="mt-4 max-w-3xl leading-7 text-[#AAB4C0]">{description}</p>
        <div className="mt-9 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="rounded-2xl border border-[#232A33] bg-[#12161B] p-5 sm:p-7">{children}</div>
          <aside className="h-fit rounded-2xl border border-[#232A33] bg-[#101317] p-5">
            <h2 className="font-semibold">Use your business figures</h2>
            <p className="mt-2 text-sm leading-6 text-[#AAB4C0]">These tools calculate from the values you enter. Results are planning estimates. Confirm scope, costs and service conditions before quoting or scheduling.</p>
            <Link href="/cleaning/services" className="mt-4 inline-flex items-center text-sm font-semibold text-[#F0F3F6]">Explore service-specific tools <ArrowRight className="ml-2 h-4 w-4" /></Link>
          </aside>
        </div>
      </div>
    </main>
    <Footer />
  </div>;
}

function Field({ label, value, set, suffix, min = 0, step = "1" }: { label: string; value: string; set: (value: string) => void; suffix?: string; min?: number; step?: string }) {
  return <label className="block text-sm text-[#C1CAD4]">{label}<div className="mt-2 flex items-center rounded-lg border border-[#38424F] bg-[#0B0D10] focus-within:border-[#8B95A5]"><input type="number" min={min} step={step} value={value} onChange={e => set(e.target.value)} className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[#F0F3F6] outline-none" />{suffix && <span className="px-3 text-xs text-[#8B95A5]">{suffix}</span>}</div></label>;
}

function Result({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="rounded-xl border border-[#38424F] bg-[#0B0D10] p-4"><p className="text-xs uppercase tracking-wide text-[#8B95A5]">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p>{detail && <p className="mt-1 text-sm text-[#AAB4C0]">{detail}</p>}</div>;
}

function ToolCard({ title, detail, href }: { title: string; detail: string; href: string }) {
  return <Link href={href} className="group rounded-xl border border-[#232A33] bg-[#12161B] p-5 hover:border-[#687382]"><h3 className="font-semibold">{title}<ArrowRight className="ml-2 inline h-4 w-4 transition-transform group-hover:translate-x-1" /></h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{detail}</p></Link>;
}

const toolInfo = [
  ["quote-builder", "Cleaning quote builder", "Estimate labour, materials, travel and target margin from your service scope."],
  ["job-cost-sheet", "Cleaning job cost sheet", "Compare quoted and actual labour, travel, materials and revenue."],
  ["checklist-generator", "Cleaning checklist generator", "Build a printable job checklist for a selected cleaning service."],
  ["service-pricing", "Cleaning service pricing", "Calculate a minimum rate from operating cost, productive hours and target margin."],
  ["job-profitability", "Cleaning job profitability", "Review contribution and variance after completing a job."],
  ["recurring-revenue", "Recurring cleaning revenue", "Estimate visit volume and monthly revenue from repeat services."],
  ["route-cost", "Cleaning route cost", "Estimate route travel cost and distribute it across planned visits."],
  ["capacity-planner", "Cleaning capacity planner", "Estimate deliverable cleaning hours from staff hours and operating time."],
  ["booking-revenue", "Cleaning booking revenue", "Forecast revenue from bookings, average service value and cancellations."],
  ["cash-flow", "Cleaning cash-flow planner", "Model opening cash, expected collections, payroll, supplies and bills."],
  ["missed-calls", "Cleaning missed-call triage", "Prioritise callback work using urgency and customer context."],
  ["lead-conversion", "Cleaning lead conversion", "Measure enquiry, quote and acceptance rates."],
  ["invoice-follow-up", "Cleaning invoice follow-up", "Prepare a clear manual collection plan from due date and account status."],
  ["profile-photos", "Cleaning profile photo planner", "Create a practical photo shot list for a cleaning business profile."],
  ["review-reply", "Cleaning review reply helper", "Draft a privacy-aware response outline for a customer review."],
] as const;

export function CleaningToolsHubPage() {
  return <Shell title="Cleaning business tools" description="Practical calculators and guided tools built around cleaning-business costs, work and service delivery.">
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {toolInfo.map(([slug, title, detail]) => <ToolCard key={slug} title={title} detail={detail} href={"/cleaning/tools/" + slug} />)}
    </div>
    <div className="mt-10"><h2 className="text-2xl font-semibold">Tools by cleaning service</h2><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">Choose a service to open its tailored scope prompts, checklist and estimate workspace.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{cleaningServices.map(service => <ToolCard key={service.slug} title={service.name} detail={service.summary} href={"/cleaning/services/" + service.slug} />)}</div>
    </div>
  </Shell>;
}

function ToolPage({ slug }: { slug: string }) {
  const known = toolInfo.find(tool => tool[0] === slug);
  if (!known) return <CleaningToolsHubPage />;
  const [, title, description] = known;
  return <Shell title={title} description={description}><ToolForm slug={slug} /></Shell>;
}

export function CleaningInteractiveToolPage() {
  const [, params] = useRoute<{ slug: string }>("/cleaning/tools/:slug");
  return <ToolPage slug={params?.slug ?? ""} />;
}

function ServiceWorkspace({ service }: { service: Service }) {
  const [qty, setQty] = useState("1");
  const [minutes, setMinutes] = useState("30");
  const [rate, setRate] = useState("");
  const [travel, setTravel] = useState("");
  const [materials, setMaterials] = useState("");
  const [margin, setMargin] = useState("20");
  const [checked, setChecked] = useState<string[]>([]);
  const quantity = num(qty), labourHours = quantity * num(minutes) / 60;
  const totalCost = labourHours * num(rate) + num(travel) + num(materials);
  const target = Math.min(90, Math.max(0, num(margin))) / 100;
  const quote = target < 1 ? totalCost / (1 - target) : totalCost;
  return <Shell title={service.name + " planning tool"} description={service.summary}>
    <p className="text-sm leading-6 text-[#AAB4C0]">{service.summary}</p>
    <h2 className="mt-6 font-semibold">Scope prompts</h2>
    <ul className="mt-3 grid gap-2 sm:grid-cols-2">{service.prompts.map(prompt => <li key={prompt} className="rounded-lg border border-[#232A33] p-3 text-sm text-[#C1CAD4]">{prompt}</li>)}</ul>
    <div className="mt-6 grid gap-4 sm:grid-cols-2">
      <Field label={"Number of " + service.unit} value={qty} set={setQty} />
      <Field label="Estimated minutes per unit" value={minutes} set={setMinutes} suffix="min" />
      <Field label="Labour cost or charge rate" value={rate} set={setRate} suffix="AUD/hour" step="0.01" />
      <Field label="Travel and access cost" value={travel} set={setTravel} suffix="AUD" step="0.01" />
      <Field label="Materials and consumables" value={materials} set={setMaterials} suffix="AUD" step="0.01" />
      <Field label="Target gross margin" value={margin} set={setMargin} suffix="%" />
    </div>
    <div className="mt-6 grid gap-3 sm:grid-cols-3"><Result label="Planned labour" value={labourHours.toFixed(2) + " h"} /><Result label="Estimated cost" value={money(totalCost)} /><Result label="Indicative quote" value={money(quote)} detail="Based only on the values entered" /></div>
    <h2 className="mt-8 font-semibold">Service checklist</h2>
    <p className="mt-1 text-sm text-[#AAB4C0]">{service.boundary}</p>
    <div className="mt-3 space-y-2">{service.tasks.map(task => <label key={task} className="flex cursor-pointer gap-3 rounded-lg border border-[#232A33] p-3 text-sm text-[#C1CAD4]"><input type="checkbox" checked={checked.includes(task)} onChange={() => setChecked(items => items.includes(task) ? items.filter(item => item !== task) : [...items, task])} className="mt-0.5 accent-white" />{task}</label>)}</div>
    <div className="mt-5 flex flex-wrap gap-3"><button type="button" onClick={() => window.print()} className="inline-flex h-10 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold"><Printer className="mr-2 h-4 w-4" />Print service plan</button><button type="button" onClick={() => { setQty("1"); setMinutes("30"); setRate(""); setTravel(""); setMaterials(""); setMargin("20"); setChecked([]); }} className="inline-flex h-10 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold"><RotateCcw className="mr-2 h-4 w-4" />Reset</button></div>
  </Shell>;
}

export function CleaningServiceToolPage() {
  const [, params] = useRoute<{ slug: string }>("/cleaning/services/:slug");
  const service = cleaningServices.find(item => item.slug === params?.slug);
  if (!service) return <CleaningToolsHubPage />;
  return <ServiceWorkspace service={service} />;
}

function ToolForm({ slug }: { slug: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  const get = (key: string, fallback = "0") => v[key] ?? fallback;
  const put = (key: string) => (value: string) => setV(old => ({ ...old, [key]: value }));
  const outputs = useMemo(() => {
    const n = (key: string, fallback = "0") => num(get(key, fallback));
    switch (slug) {
      case "quote-builder": { const labour = n("units", "1") * n("mins", "30") / 60 * n("rate"); const costs = labour + n("travel") + n("materials"); const m = Math.min(90, Math.max(0, n("margin", "20"))) / 100; return [{ label: "Planned labour", value: (n("units", "1") * n("mins", "30") / 60).toFixed(2) + " h" }, { label: "Cost base", value: money(costs) }, { label: "Indicative quote", value: money(costs / (1 - m)) }]; }
      case "job-cost-sheet": case "job-profitability": { const quoted = n("quoted"); const actual = n("actualHours") * n("rate") + n("travel") + n("materials"); return [{ label: "Actual cost", value: money(actual) }, { label: "Contribution", value: money(n("revenue") - actual) }, { label: "Variance to quote", value: money(quoted - actual) }]; }
      case "service-pricing": { const hours = Math.max(0.01, n("monthlyHours")); const base = n("overheads") / hours + n("wageRate") + n("materialsPerHour"); const m = Math.min(90, Math.max(0, n("margin", "25"))) / 100; return [{ label: "Overhead per productive hour", value: money(n("overheads") / hours) }, { label: "Minimum hourly sell rate", value: money(base / (1 - m)) }]; }
      case "recurring-revenue": { const visits = n("customers") * n("visits", "4"); const gross = visits * n("price"); return [{ label: "Monthly visits", value: String(visits) }, { label: "Monthly revenue", value: money(gross) }, { label: "After churn allowance", value: money(gross * (1 - Math.min(100, n("churn")) / 100)) }]; }
      case "route-cost": { const cost = n("km") * n("perKm") + n("travelHours") * n("wageRate"); const visits = Math.max(1, n("visits", "1")); return [{ label: "Route cost", value: money(cost) }, { label: "Cost per visit", value: money(cost / visits) }]; }
      case "capacity-planner": { const net = Math.max(0, n("paidHours") - n("nonCleaningHours")); const booked = n("bookedHours"); return [{ label: "Available cleaning capacity", value: net.toFixed(1) + " h" }, { label: "Utilisation", value: net ? Math.min(100, booked / net * 100).toFixed(1) + "%" : "0%" }, { label: "Remaining capacity", value: Math.max(0, net - booked).toFixed(1) + " h" }]; }
      case "booking-revenue": { const gross = n("bookings") * n("averageValue"); const adjusted = gross * (1 - Math.min(100, n("cancelPct")) / 100); return [{ label: "Gross booked value", value: money(gross) }, { label: "After cancellation allowance", value: money(adjusted) }]; }
      case "cash-flow": { const end = n("opening") + n("collections") + n("otherIn") - n("payroll") - n("supplies") - n("bills"); return [{ label: "Projected closing cash", value: money(end) }, { label: "Net movement", value: money(end - n("opening")) }]; }
      case "missed-calls": { const urgent = n("urgent"); const existing = n("existing"); const other = n("other"); return [{ label: "Priority callback queue", value: String(urgent + existing + other) + " calls" }, { label: "First callback group", value: String(urgent) + " urgent / same-day" }, { label: "Customer follow-up", value: String(existing + other) + " calls" }]; }
      case "lead-conversion": { const enquiries = n("enquiries"); const quotes = n("quotes"); const wins = n("wins"); return [{ label: "Quote rate", value: enquiries ? (quotes / enquiries * 100).toFixed(1) + "%" : "0%" }, { label: "Quote acceptance", value: quotes ? (wins / quotes * 100).toFixed(1) + "%" : "0%" }, { label: "Won jobs", value: String(wins) }]; }
      case "invoice-follow-up": return [{ label: "Outstanding balance", value: money(n("balance")) }, { label: "Days overdue", value: String(n("days")) }, { label: "Next step", value: n("days") <= 0 ? "Confirm invoice and due date" : n("dispute") ? "Pause reminders and resolve the query" : "Check contact preference, then send a courteous reminder" }];
      case "profile-photos": case "review-reply": return [{ label: "Ready", value: "Use the checklist below" }];
      default: return [];
    }
  }, [v, slug]);
  const fields: Record<string, Array<[string, string, string?]>> = {
    "quote-builder": [["units", "Rooms, zones or service units", "units"], ["mins", "Minutes per unit", "min"], ["rate", "Labour cost per hour", "AUD/hour"], ["travel", "Travel and access cost", "AUD"], ["materials", "Materials and consumables", "AUD"], ["margin", "Target gross margin", "%"]],
    "job-cost-sheet": [["revenue", "Job revenue", "AUD"], ["quoted", "Quoted cost estimate", "AUD"], ["actualHours", "Actual labour hours", "hours"], ["rate", "Labour cost per hour", "AUD"], ["travel", "Travel cost", "AUD"], ["materials", "Materials and consumables", "AUD"]],
    "job-profitability": [["revenue", "Job revenue", "AUD"], ["quoted", "Quoted cost estimate", "AUD"], ["actualHours", "Actual labour hours", "hours"], ["rate", "Labour cost per hour", "AUD"], ["travel", "Travel cost", "AUD"], ["materials", "Materials and consumables", "AUD"]],
    "service-pricing": [["overheads", "Monthly operating overheads", "AUD"], ["monthlyHours", "Monthly productive cleaning hours", "hours"], ["wageRate", "Labour cost per productive hour", "AUD/hour"], ["materialsPerHour", "Materials cost per productive hour", "AUD/hour"], ["margin", "Target gross margin", "%"]],
    "recurring-revenue": [["customers", "Active recurring customers", "customers"], ["visits", "Visits per customer each month", "visits"], ["price", "Average revenue per visit", "AUD"], ["churn", "Expected cancellation allowance", "%"]],
    "route-cost": [["km", "Total route distance", "km"], ["perKm", "Vehicle cost per km", "AUD/km"], ["travelHours", "Total travel hours", "hours"], ["wageRate", "Staff cost per hour", "AUD/hour"], ["visits", "Cleaning visits on route", "visits"]],
    "capacity-planner": [["paidHours", "Paid staff hours in period", "hours"], ["nonCleaningHours", "Travel, breaks and admin hours", "hours"], ["bookedHours", "Booked cleaning hours", "hours"]],
    "booking-revenue": [["bookings", "Booked cleaning visits", "visits"], ["averageValue", "Average service value", "AUD"], ["cancelPct", "Cancellation allowance", "%"]],
    "cash-flow": [["opening", "Opening cash", "AUD"], ["collections", "Expected customer collections", "AUD"], ["otherIn", "Other expected inflows", "AUD"], ["payroll", "Payroll and contractor costs", "AUD"], ["supplies", "Cleaning supplies and equipment", "AUD"], ["bills", "Other bills and obligations", "AUD"]],
    "missed-calls": [["urgent", "Urgent or same-day callbacks", "calls"], ["existing", "Existing customer callbacks", "calls"], ["other", "Other new enquiries", "calls"]],
    "lead-conversion": [["enquiries", "Cleaning enquiries received", "enquiries"], ["quotes", "Quotes sent", "quotes"], ["wins", "Quotes accepted", "jobs"]],
    "invoice-follow-up": [["balance", "Outstanding invoice balance", "AUD"], ["days", "Days past due date", "days"], ["dispute", "Open billing query (1 yes, 0 no)", "0 or 1"]],
    "review-reply": [["service", "Service type code", "1 residential, 2 office, 3 turnover"], ["sentiment", "Review sentiment", "1 positive, 2 mixed, 3 concern"]],
  };
  const data = fields[slug] ?? [];
  const extra = slug === "checklist-generator" ? <ChecklistGenerator /> : slug === "missed-calls" ? <p className="mt-4 rounded-lg bg-[#0B0D10] p-4 text-sm leading-6 text-[#AAB4C0]">Call the customer back in the order shown. Record consent and preferred contact channel. This tool does not place calls.</p> : slug === "invoice-follow-up" ? <p className="mt-4 rounded-lg bg-[#0B0D10] p-4 text-sm leading-6 text-[#AAB4C0]">Check the invoice, due date and customer history before contacting them. Pause reminders during a dispute or payment arrangement.</p> : slug === "profile-photos" ? <ProfilePhotoPlanner /> : slug === "review-reply" ? <ReviewHelper /> : null;
  return <div>
    <p className="text-sm leading-6 text-[#AAB4C0]">Enter your cleaning-business figures. Calculations run in this page and are not sent to a service.</p>
    {data.length > 0 && <div className="mt-5 grid gap-4 sm:grid-cols-2">{data.map(([key, label, suffix]) => <Field key={key} label={label} value={get(key)} set={put(key)} suffix={suffix} step="0.01" />)}</div>}
    {slug !== "checklist-generator" && <div className="mt-6 grid gap-3 sm:grid-cols-3">{outputs.map(o => <Result key={o.label} {...o} />)}</div>}
    {extra}
  </div>;
}

function ChecklistGenerator() {
  const [slug, setSlug] = useState(cleaningServices[0].slug);
  const [checked, setChecked] = useState<string[]>([]);
  const service = cleaningServices.find(s => s.slug === slug) ?? cleaningServices[0];
  return <div className="mt-5">
    <label className="text-sm text-[#C1CAD4]">Cleaning service<select value={slug} onChange={e => { setSlug(e.target.value); setChecked([]); }} className="mt-2 block h-11 w-full rounded-lg border border-[#38424F] bg-[#0B0D10] px-3 text-[#F0F3F6]">{cleaningServices.map(s => <option key={s.slug} value={s.slug}>{s.name}</option>)}</select></label>
    <p className="mt-4 text-sm text-[#AAB4C0]">{service.boundary}</p>
    <div className="mt-3 space-y-2">{service.tasks.map(task => <label key={task} className="flex gap-3 rounded-lg border border-[#232A33] p-3 text-sm"><input type="checkbox" checked={checked.includes(task)} onChange={() => setChecked(xs => xs.includes(task) ? xs.filter(x => x !== task) : [...xs, task])} className="accent-white" />{task}</label>)}</div>
    <button onClick={() => window.print()} className="mt-4 inline-flex h-10 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold"><Printer className="mr-2 h-4 w-4" />Print checklist</button>
  </div>;
}

function ProfilePhotoPlanner() {
  const [service, setService] = useState(cleaningServices[0].name);
  const [checked, setChecked] = useState<string[]>([]);
  const shots = [
    "Team at work using the agreed service setup",
    "A clear result for the selected cleaning service",
    "Equipment and vehicle presentation",
    "A detail image showing finish or quality",
    "A before-and-after pair where the customer has consented",
    "A current service-area or business-location image",
  ];
  return <div className="mt-5">
    <label className="text-sm text-[#C1CAD4]">Featured cleaning service<select value={service} onChange={e => setService(e.target.value)} className="mt-2 block h-11 w-full rounded-lg border border-[#38424F] bg-[#0B0D10] px-3 text-[#F0F3F6]">{cleaningServices.map(s => <option key={s.slug}>{s.name}</option>)}</select></label>
    <p className="mt-4 text-sm leading-6 text-[#AAB4C0]">Photo plan for {service}: use this shot list to prepare authentic, current images. Get consent before showing customers, addresses, faces or personal belongings.</p>
    <div className="mt-3 space-y-2">{shots.map(shot => <label key={shot} className="flex gap-3 rounded-lg border border-[#232A33] p-3 text-sm"><input type="checkbox" checked={checked.includes(shot)} onChange={() => setChecked(items => items.includes(shot) ? items.filter(item => item !== shot) : [...items, shot])} className="accent-white" />{shot}</label>)}</div>
    <button onClick={() => window.print()} className="mt-4 inline-flex h-10 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold"><Printer className="mr-2 h-4 w-4" />Print photo plan</button>
  </div>;
}

function ReviewHelper() {
  const [service, setService] = useState("Residential cleaning");
  const [tone, setTone] = useState("positive");
  const [detail, setDetail] = useState("");
  const [result, setResult] = useState("");
  return <div className="mt-5 space-y-4">
    <label className="block text-sm text-[#C1CAD4]">Cleaning service<input value={service} onChange={e => setService(e.target.value)} className="mt-2 h-11 w-full rounded-lg border border-[#38424F] bg-[#0B0D10] px-3 text-[#F0F3F6]" /></label>
    <label className="block text-sm text-[#C1CAD4]">Review tone<select value={tone} onChange={e => setTone(e.target.value)} className="mt-2 h-11 w-full rounded-lg border border-[#38424F] bg-[#0B0D10] px-3 text-[#F0F3F6]"><option>positive</option><option>mixed</option><option>concern</option></select></label>
    <label className="block text-sm text-[#C1CAD4]">Non-sensitive detail to acknowledge<textarea value={detail} onChange={e => setDetail(e.target.value)} maxLength={240} rows={3} className="mt-2 w-full rounded-lg border border-[#38424F] bg-[#0B0D10] p-3 text-[#F0F3F6]" /></label>
    <button onClick={() => setResult(tone === "positive" ? `Thank you for choosing our ${service.toLowerCase()} service. We're glad the team made a positive difference${detail ? " with " + detail : ""}. We appreciate your feedback.` : tone === "mixed" ? `Thank you for sharing feedback about our ${service.toLowerCase()} service${detail ? " and " + detail : ""}. We appreciate the opportunity to review this and will follow up through an appropriate channel.` : `Thank you for bringing your concerns about our ${service.toLowerCase()} service to our attention. We take feedback seriously and will contact you privately to understand and address the issue.`)} className="h-10 rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10]">Create reply draft</button>
    {result && <p className="rounded-lg border border-[#38424F] bg-[#0B0D10] p-4 text-sm leading-6">{result}</p>}
    <p className="text-xs text-[#8B95A5]">Review the draft before posting. Keep customer details private.</p>
  </div>;
}
