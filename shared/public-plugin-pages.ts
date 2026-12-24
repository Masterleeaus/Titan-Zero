/** Explicit native marketing paths. Indexing is not a product release certification. */
export const PUBLIC_MARKETING_ORIGIN = "https://titanzero.io";
const pluginSeo: Readonly<Record<string, Readonly<{ title: string; description: string }>>> = Object.freeze({
  "/plugins": { title: "WordPress Tools for Cleaning Businesses", description: "Explore local scheduling and enquiry tools for cleaning businesses, with optional Titan Zero connections subject to verified availability." },
  "/plugins/scheduling-enquiries-manager": { title: "Scheduling & Enquiries Manager", description: "Manage cleaning bookings, calendars and enquiries locally in WordPress, with optional connected workflows in Titan Zero." },
  "/plugins/scheduling-enquiries-manager/free": { title: "Free Local Booking and Enquiry Tools", description: "Local cleaning bookings, enquiry management, customer records and deterministic Smart Tasks without hosted AI or a Titan Zero account." },
  "/plugins/scheduling-enquiries-manager/assistant": { title: "Assistant for Connected Cleaning Workflows", description: "Learn about reactive assistance within a Titan Zero plan for cleaning workflows, subject to verified availability and business controls." },
  "/plugins/scheduling-enquiries-manager/team": { title: "Team for Connected Cleaning Workflows", description: "Explore governed proactive Sales, Operations and Finance assistance for cleaning businesses, subject to verified availability." },
  "/plugins/scheduling-enquiries-manager/compatibility": { title: "Scheduling Plugin Compatibility", description: "Review WordPress and PHP compatibility and fresh installation requirements for the cleaning scheduling and enquiry plugin." },
  "/plugins/scheduling-enquiries-manager/installation": { title: "Scheduling Plugin Installation", description: "Learn local setup for cleaning services, booking forms, calendars and the client portal." },
  "/plugins/scheduling-enquiries-manager/billing": { title: "Scheduling Plugin Plans and Availability", description: "Understand the local Free plugin, optional Titan Zero plans for cleaning businesses, AI budget controls and current verification status." },
  "/plugins/scheduling-enquiries-manager/faq": { title: "Scheduling Plugin Questions", description: "Answers about local cleaning bookings, enquiries, data handling and optional Titan Zero connections." },
});

const cleaningSeo: Readonly<Record<string, Readonly<{ title: string; description: string }>>> = Object.freeze({
  "/start-cleaning-business": { title: "Start a Cleaning Business", description: "Explore the start a cleaning business page for cleaning businesses." },
  "/cleaning-academy": { title: "Cleaning Academy", description: "Explore the cleaning academy page for cleaning businesses." },
  "/expand-cleaning-business": { title: "Expand a Cleaning Business", description: "Explore the expand a cleaning business page for cleaning businesses." },
  "/cleaning-opportunities": { title: "Cleaning Opportunities", description: "Explore the cleaning opportunities page for cleaning businesses." },
  "/cleaning-business-software": { title: "Cleaning Business Software", description: "Explore the cleaning business software page for cleaning businesses." },
  "/ai-for-cleaning-businesses": { title: "AI for Cleaning Businesses", description: "Explore the ai for cleaning businesses page for cleaning businesses." },
  "/cleaning": { title: "Cleaning Business Guides", description: "Explore the cleaning business guides page for cleaning businesses." },
  "/cleaning/tools": { title: "Cleaning Business Tools", description: "Explore the cleaning business tools page for cleaning businesses." },
  "/cleaning/training": { title: "Cleaning Training Guide", description: "Explore the cleaning training guide page for cleaning businesses." },
  "/cleaning/pricing": { title: "Cleaning Pricing Guide", description: "Explore the cleaning pricing guide page for cleaning businesses." },
  "/cleaning/quoting": { title: "Cleaning Quoting Guide", description: "Explore the cleaning quoting guide page for cleaning businesses." },
  "/cleaning/job-costing": { title: "Cleaning Job Costing Guide", description: "Explore the cleaning job costing guide page for cleaning businesses." },
  "/cleaning/checklists": { title: "Cleaning Checklists Guide", description: "Explore the cleaning checklists guide page for cleaning businesses." },
  "/cleaning/recurring-services": { title: "Recurring Cleaning Services Guide", description: "Explore the recurring cleaning services guide page for cleaning businesses." },
  "/cleaning/route-planning": { title: "Cleaning Route Planning Guide", description: "Explore the cleaning route planning guide page for cleaning businesses." },
  "/cleaning/follow-up": { title: "Cleaning Follow-up Guide", description: "Explore the cleaning follow-up guide page for cleaning businesses." },
  "/cleaning/tools/quote-builder": { title: "Cleaning quote builder", description: "A cleaning business planning tool for cleaning quote builder." },
  "/cleaning/tools/job-cost-sheet": { title: "Cleaning job cost sheet", description: "A cleaning business planning tool for cleaning job cost sheet." },
  "/cleaning/tools/checklist-generator": { title: "Cleaning checklist generator", description: "A cleaning business planning tool for cleaning checklist generator." },
  "/cleaning/tools/service-pricing": { title: "Cleaning service pricing", description: "A cleaning business planning tool for cleaning service pricing." },
  "/cleaning/tools/job-profitability": { title: "Cleaning job profitability", description: "A cleaning business planning tool for cleaning job profitability." },
  "/cleaning/tools/recurring-revenue": { title: "Recurring cleaning revenue", description: "A cleaning business planning tool for recurring cleaning revenue." },
  "/cleaning/tools/route-cost": { title: "Cleaning route cost", description: "A cleaning business planning tool for cleaning route cost." },
  "/cleaning/tools/capacity-planner": { title: "Cleaning capacity planner", description: "A cleaning business planning tool for cleaning capacity planner." },
  "/cleaning/tools/booking-revenue": { title: "Cleaning booking revenue", description: "A cleaning business planning tool for cleaning booking revenue." },
  "/cleaning/tools/cash-flow": { title: "Cleaning cash-flow planner", description: "A cleaning business planning tool for cleaning cash-flow planner." },
  "/cleaning/tools/missed-calls": { title: "Cleaning missed-call triage", description: "A cleaning business planning tool for cleaning missed-call triage." },
  "/cleaning/tools/lead-conversion": { title: "Cleaning lead conversion", description: "A cleaning business planning tool for cleaning lead conversion." },
  "/cleaning/tools/invoice-follow-up": { title: "Cleaning invoice follow-up", description: "A cleaning business planning tool for cleaning invoice follow-up." },
  "/cleaning/tools/profile-photos": { title: "Cleaning profile photo planner", description: "A cleaning business planning tool for cleaning profile photo planner." },
  "/cleaning/tools/review-reply": { title: "Cleaning review reply helper", description: "A cleaning business planning tool for cleaning review reply helper." },
  "/cleaning/services/residential": { title: "Residential Cleaning", description: "Explore service scope and planning considerations for residential cleaning." },
  "/cleaning/services/commercial-office": { title: "Commercial And Office Cleaning", description: "Explore service scope and planning considerations for commercial and office cleaning." },
  "/cleaning/services/bond-end-of-lease": { title: "Bond And End-Of-Lease Cleaning", description: "Explore service scope and planning considerations for bond and end-of-lease cleaning." },
  "/cleaning/services/post-construction": { title: "Post-Construction Cleaning", description: "Explore service scope and planning considerations for post-construction cleaning." },
  "/cleaning/services/construction-site-clean-up": { title: "Construction-Site Clean-Up", description: "Explore service scope and planning considerations for construction-site clean-up." },
  "/cleaning/services/strata-common-areas": { title: "Strata And Common-Area Cleaning", description: "Explore service scope and planning considerations for strata and common-area cleaning." },
  "/cleaning/services/hard-floor-care": { title: "Hard-Floor Care", description: "Explore service scope and planning considerations for hard-floor care." },
  "/cleaning/services/carpet-upholstery": { title: "Carpet And Upholstery Cleaning", description: "Explore service scope and planning considerations for carpet and upholstery cleaning." },
  "/cleaning/services/window-cleaning": { title: "Window Cleaning", description: "Explore service scope and planning considerations for window cleaning." },
  "/cleaning/services/pressure-cleaning": { title: "Pressure Cleaning", description: "Explore service scope and planning considerations for pressure cleaning." },
  "/cleaning/services/roof-soft-washing": { title: "Roof Soft Washing", description: "Explore service scope and planning considerations for roof soft washing." },
  "/cleaning/services/solar-panel-cleaning": { title: "Solar-Panel Cleaning", description: "Explore service scope and planning considerations for solar-panel cleaning." },
  "/cleaning/services/healthcare-ndis-cleaning": { title: "Healthcare Cleaning, Including Ndis Homes", description: "Explore service scope and planning considerations for healthcare cleaning, including ndis homes." },
  "/cleaning/services/medical-equipment-external": { title: "Medical-Equipment Cleaning (External Surfaces)", description: "Explore service scope and planning considerations for medical-equipment cleaning (external surfaces)." },
  "/cleaning/services/short-stay-turnover": { title: "Short-Stay Turnover Cleaning", description: "Explore service scope and planning considerations for short-stay turnover cleaning." },
  "/cleaning/services/car-detailing": { title: "Car Detailing", description: "Explore service scope and planning considerations for car detailing." },
  "/cleaning/services/appliance-cleaning": { title: "Appliance Cleaning (External And Accessible Parts)", description: "Explore service scope and planning considerations for appliance cleaning (external and accessible parts)." },
  "/cleaning/services/stone-terrazzo-care": { title: "Stone And Terrazzo Care And Restoration", description: "Explore service scope and planning considerations for stone and terrazzo care and restoration." },
  "/cleaning/services/garden-maintenance": { title: "Garden Maintenance And Clean-Ups", description: "Explore service scope and planning considerations for garden maintenance and clean-ups." },
  "/cleaning/services/real-estate-portfolio": { title: "Real-Estate Portfolio Management", description: "Explore service scope and planning considerations for real-estate portfolio management." },
  "/cleaning/services/pool-spa-servicing": { title: "Pool And Spa Servicing", description: "Explore service scope and planning considerations for pool and spa servicing." },
  "/cleaning/services/pond-water-feature": { title: "Pond And Water-Feature Maintenance", description: "Explore service scope and planning considerations for pond and water-feature maintenance." },
  "/cleaning/services/aquarium-maintenance": { title: "Aquarium Maintenance", description: "Explore service scope and planning considerations for aquarium maintenance." },
});
const articleSeo: Readonly<Record<string, Readonly<{ title: string; description: string }>>> = Object.freeze({
  "/blog/start-a-cleaning-business-first-customer": { title: "A practical path from cleaning skills to your first customer", description: "Turn a cleaning business idea into a focused first offer by choosing a service, understanding its costs and planning how to reach suitable customers." },
  "/blog/cleaning-quotes-clear-scope-pricing": { title: "Build cleaning quotes around scope, time and real costs", description: "A useful cleaning quote explains the work and shows how labour, travel, materials and conditions shape the price." },
  "/blog/expand-cleaning-business-new-service": { title: "Assess a new cleaning service before you add it", description: "Evaluate customer demand, staff capability, equipment, safety requirements and capacity before committing to a specialist service." },
  "/blog/commercial-cleaning-recurring-quality": { title: "Make recurring commercial cleaning easier to manage", description: "Reliable recurring work depends on clear site instructions, consistent checks, good communication and a way to act on exceptions." },
  "/blog/cleaning-staff-training-job-readiness": { title: "Connect cleaning staff training to the work they perform", description: "Training is more useful when course learning, practical assessment, supervisor review and job requirements are clearly distinguished." },
  "/blog/cleaning-job-costing-learn-from-actuals": { title: "Use completed cleaning jobs to improve your cost estimates", description: "Comparing planned and actual job data can reveal better assumptions for labour, travel, materials and service profitability." },
});
const coreSeo: Readonly<Record<string, Readonly<{ title: string; description: string }>>> = Object.freeze({
  "/": { title: "Cleaning Business Operating System", description: "Explore cleaning business guidance, service workflows and the independent WordPress scheduling plugin." },
  "/features": { title: "Cleaning Business Features", description: "Explore service lifecycle records, approvals and operating tools for cleaning businesses." },
  "/use-cases": { title: "Cleaning Business Workflows", description: "Explore examples of cleaning enquiries, quotes, jobs and payment workflows." },
  "/integrations": { title: "Cleaning Business Integrations", description: "Explore native business records, local WordPress tools and governed connections." },
  "/blog": { title: "Cleaning Business Guides", description: "Practical cleaning business learning, scope, costs and operational guidance." },
  "/contact": { title: "Contact Titan Zero", description: "Get in touch about cleaning business guidance or platform support." },
});
export const HELD_COMMERCIAL_MARKETING_PATHS = Object.freeze(["/pricing", "/plugins/scheduling-enquiries-manager/assistant", "/plugins/scheduling-enquiries-manager/team", "/plugins/scheduling-enquiries-manager/billing"]);
export const PUBLIC_ARTICLE_MARKETING_PATHS = Object.freeze(Object.keys(articleSeo));
export const PUBLIC_PLUGIN_MARKETING_PATHS = Object.freeze(Object.keys(pluginSeo).filter(p => !HELD_COMMERCIAL_MARKETING_PATHS.includes(p)));

// These mounted pages stay accessible, but are not promoted while the existing
// calculator accuracy (#1333) and learner/AI delivery (#1320/#1321/#631) gates are open.
// All service workspaces share the same quote calculator, so hold them together.
export const HELD_CLEANING_MARKETING_PATHS = Object.freeze(Object.keys(cleaningSeo).filter(page =>
  page.startsWith("/cleaning/tools/") || page.startsWith("/cleaning/services/") ||
  ["/cleaning-academy", "/cleaning/training", "/ai-for-cleaning-businesses"].includes(page)));
export const PUBLIC_CLEANING_MARKETING_PATHS = Object.freeze(Object.keys(cleaningSeo).filter(page => !HELD_CLEANING_MARKETING_PATHS.includes(page)));
export const PUBLIC_MARKETING_PATHS = Object.freeze([...Object.keys(coreSeo), ...PUBLIC_PLUGIN_MARKETING_PATHS, ...PUBLIC_CLEANING_MARKETING_PATHS, ...PUBLIC_ARTICLE_MARKETING_PATHS]);

export function isIndexableMarketingPath(path: string): boolean {
  const page = normalized(path);
  return PUBLIC_MARKETING_PATHS.includes(page);
}

/** First-party marketing gets factual, product-specific crawler metadata, not tenant branding. */
export function resolvePublicPluginMarketingSeo(pagePath: string, origin: string) {
  const page = normalized(pagePath);
  try {
    if (new URL(origin).origin !== PUBLIC_MARKETING_ORIGIN || !PUBLIC_MARKETING_PATHS.includes(page)) return null;
  } catch { return null; }
  const meta = coreSeo[page] ?? pluginSeo[page] ?? cleaningSeo[page] ?? articleSeo[page];
  return Object.freeze({ title: `${meta.title} | Titan Zero`, description: meta.description, canonicalUrl: `${PUBLIC_MARKETING_ORIGIN}${page}` });
}

function normalized(path: string): string {
  return path.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
}

export function isUnapprovedPluginMarketingPath(path: string): boolean {
  const page = normalized(path);
  let classified = page;
  // An encoded variant is never an additional approved canonical path.
  try { classified = decodeURIComponent(page); } catch { /* retain original malformed path */ }
  return /^(?:\/plugins(?:\/|$)|\/cleaning(?:\/|$|-)|\/start-cleaning-business(?:\/|$)|\/expand-cleaning-business(?:\/|$)|\/ai-for-cleaning-businesses(?:\/|$)|\/(?:pricing|blog|privacy|terms|cookies|about)(?:\/|$))/i.test(classified) && !isIndexableMarketingPath(page);
}

/** Same-site custom entries can tune existing public paths, never promote a held or private path.
 * Only known same-site routes belong in this sitemap; reject external and bearer-bearing URLs.
 */
export function normalizeMarketingSitemapUrl(value: unknown, _baseUrl: string): string | null {
  if (typeof value !== "string" || !value || value !== value.trim() || /[?#%\\]/.test(value) || Array.from(value).some(ch => ch.charCodeAt(0) <= 32) || /\/(?:\.{1,2})(?:\/|$)/.test(value)) return null;
  // The integrated site has a single canonical origin; request headers and configured
  // arbitrary external origins cannot become approved sitemap domains.
  if (!value.startsWith("/") && !/^https?:\/\//i.test(value) || value.startsWith("//")) return null;
  try {
    const url = new URL(value, PUBLIC_MARKETING_ORIGIN);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    if (!["titanzero.pro", "www.titanzero.pro", "titanzero.io", "www.titanzero.io"].includes(url.hostname)) return null;
    if (!isIndexableMarketingPath(url.pathname)) return null;
    return normalized(url.pathname);
  } catch { return null; }
}

export function isUnapprovedPluginSitemapUrl(value: unknown, baseUrl: string): boolean {
  return normalizeMarketingSitemapUrl(value, baseUrl) === null;
}
