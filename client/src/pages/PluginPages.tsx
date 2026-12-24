import { ProductPage } from "@/components/landing/ProductPage";

type PluginPageData = Parameters<typeof ProductPage>[0];

const pluginReadme = "https://github.com/Masterleeaus/Scheduling-Enquiries-Manager/blob/main/titan-zero-scheduling-enquiries-manager/readme.txt";
const pluginRoot = "/plugins/scheduling-enquiries-manager";

const suite: PluginPageData = {
  path: "/plugins",
  eyebrow: "Titan Zero WordPress plugins",
  title: "Independent WordPress tools, connected to one cleaning business platform.",
  description: "The plugin suite gives a business useful local tools on its WordPress site, with optional connections to Titan Zero for authorised native workflows.",
  intro: "Scheduling & Enquiries Manager brings website reception into the wider Titan Zero journey: learn, launch, operate, expand, automate and scale a cleaning business.",
  actionLabel: "Explore Scheduling & Enquiries Manager",
  actionHref: pluginRoot,
  referenceLink: { href: "https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/WORDPRESS_PLUGIN_SUITE.md", label: "Read the suite scope" },
  sections: [
    {
      title: "Start with scheduling and reception",
      description: "The first plugin is a standalone way to manage bookings and enquiries in WordPress.",
      cards: [
        { title: "Scheduling & Enquiries Manager", description: "Booking forms, calendars, enquiries, customer and service records, a client portal, reminders and local deterministic Smart Tasks.", points: ["Free to use locally", "No Titan Zero account or licence key required", "Optional connection to native Titan Zero workflows"], href: pluginRoot },
      ],
    },
    {
      title: "From service setup to paid work",
      description: "Connect specialist knowledge and business development to the systems that help a team quote, deliver and grow a cleaning service.",
      cards: [
        { title: "Estimates and quotes", description: "Build a clear cleaning-service scope, compare package levels, account for condition and extras, and prepare a customer-ready proposal." },
        { title: "Quality and completion", description: "Turn service procedures into job checklists, inspections, evidence and follow-up actions." },
        { title: "Finance and retention", description: "Connect completed work to invoices, payment tracking, customer history and repeat service." },
      ],
    },
    {
      title: "One native business workflow",
      description: "The WordPress plugin is independently useful for local bookings. Connected work follows the same Titan Zero business record and subscription.",
      points: ["No other plugin is required to use Scheduling & Enquiries Manager locally.", "A Scheduling customer can access eligible native quotes, invoices and payments without installing sibling plugins.", "One company subscription is intended to govern eligible connected workflows across Titan Zero and the paired WordPress site."],
    },
  ],
};

const overview: PluginPageData = {
  path: pluginRoot,
  eyebrow: "WordPress plugin · first release",
  title: "Scheduling & Enquiries Manager",
  description: "Take service bookings, manage calendars and customers, and keep enquiries moving from your WordPress site.",
  intro: "It runs independently with local records and deterministic Smart Tasks. Titan Zero connection is optional; Free does not require an account, licence key or hosted AI.",
  actionLabel: "See the free plugin",
  actionHref: pluginRoot + "/free",
  referenceLink: { href: pluginReadme, label: "View current plugin readme and disclosures" },
  sections: [
    {
      title: "What the plugin does locally",
      description: "Keep the daily reception workflow inside the WordPress site that hosts your booking form.",
      cards: [
        { title: "Bookings and calendars", description: "Set working hours, service durations and staff or resource capacity, then publish a booking form.", image: "/images/titan-zero-domestic.webp", imageAlt: "Cleaner completing a residential cleaning service", href: pluginRoot + "/free" },
        { title: "Customers and enquiries", description: "Keep customer details, service information and requests available to the business team.", href: pluginRoot + "/free" },
        { title: "Portal and reminders", description: "Create booking and client portal pages, send configured email notices, and support customer changes to bookings.", href: pluginRoot + "/installation" },
      ],
    },
    {
      title: "Choose the right detail page",
      description: "Read the standalone Free scope, connected Assistant and Team capability boundaries, or the practical support pages.",
      cards: [
        { title: "Free plugin", description: "Local bookings, customers, enquiries, portal and deterministic Smart Tasks.", href: pluginRoot + "/free" },
        { title: "Assistant upgrade", description: "Reactive help and authorised native business workflows in Titan Zero, where enabled.", href: pluginRoot + "/assistant" },
        { title: "Team upgrade", description: "Governed proactive Sales, Operations and Finance roles in Titan Zero, where enabled.", href: pluginRoot + "/team" },
        { title: "Installation and compatibility", description: "Check supported WordPress and PHP versions and the safe fresh-install path.", href: pluginRoot + "/compatibility" },
        { title: "Plans and billing", description: "Understand what is free, what belongs to a Titan Zero plan, and where plan details are available in Titan Zero.", href: pluginRoot + "/billing" },
        { title: "Privacy, FAQ and terms", description: "Review data handling, common questions, the plugin licence and connected-service terms.", href: pluginRoot + "/privacy" },
      ],
    },
  ],
};

const free: PluginPageData = {
  path: pluginRoot + "/free",
  eyebrow: "Standalone WordPress plugin",
  title: "Free booking and enquiry tools that work on your site.",
  description: "Scheduling & Enquiries Manager keeps its core reception workflow local to WordPress, without requiring a Titan Zero account or licence key.",
  intro: "The plugin is GPL-2.0-only. Its local booking and customer workflows do not require a paid upgrade. Free makes no Titan-hosted AI calls; deterministic Smart Tasks and approved local knowledge rules run on the site.",
  actionLabel: "See installation steps",
  actionHref: pluginRoot + "/installation",
  referenceLink: { href: pluginReadme, label: "Review the current feature and service disclosures" },
  sections: [
    {
      title: "Included local workflows",
      description: "Set up the work you accept and give customers a clear way to request or manage a booking.",
      cards: [
        { title: "Booking forms and calendars", description: "Configure services, durations, working hours and staff or resource capacity, then publish the form on a WordPress page or post.", image: "/images/titan-zero-deep-clean.webp", imageAlt: "Cleaning team completing a detailed clean in a bright apartment" },
        { title: "Customer records and service catalogue", description: "Keep local customer details and the services offered by your business with the booking workflow." },
        { title: "Booking page and client portal", description: "Create normal WordPress pages for booking and the client portal. Customers can use an emailed sign-in link to view or change upcoming bookings." },
        { title: "Enquiries and deterministic Smart Tasks", description: "Use local rules for enquiry triage, urgency and spam signals, approved FAQ answers and suggested staff replies." },
        { title: "Reminders and admin tools", description: "Use configured notifications, customer follow-up, an admin calendar, appointment status changes and CSV export." },
        { title: "Privacy controls", description: "Booking and customer records stay in the WordPress database unless an administrator configures an external service or connection." },
      ],
    },
    {
      title: "Free stays independent",
      description: "You can run the plugin without installing another Titan Zero plugin or connecting a hosted service.",
      points: ["No account, licence key, required sibling plugin or hosted AI is needed.", "No local booking feature is locked behind a paid tier.", "The plugin remains usable when disconnected from Titan Zero.", "Optional connected functions are separately configured and require the relevant account, consent and release support."],
    },
  ],
};

const assistant: PluginPageData = {
  path: pluginRoot + "/assistant",
  eyebrow: "Titan Zero connected capability",
  title: "Assistant: reactive help for the work you choose to do.",
  description: "The Assistant is a Titan Zero capability for questions, guidance and drafts across the authorised cleaning-business workflow.",
  intro: "Assistant describes a reactive capability within the company subscription. Connected use requires verified entitlement, site pairing, business permissions and supported availability.",
  actionLabel: "View Titan Zero plan details",
  actionHref: "/pricing",
  referenceLink: { href: pluginReadme, label: "Read the plugin's connected-service boundaries" },
  sections: [
    {
      title: "What Assistant adds",
      description: "Use reactive assistance in the native Titan Zero workspace; a person remains responsible for confirming consequential actions.",
      points: ["Ask questions and prepare drafts in permitted business context.", "Get help across quotes, bookings, jobs, invoices and payments while keeping the business record connected.", "Keep customer and service history connected to the canonical business record.", "Assistant guidance does not approve or send consequential actions on its own."],
    },
    {
      title: "Connection and funding",
      description: "A site administrator authorises the optional WordPress connection. Eligible managed AI uses Titan Zero’s configured provider funding; explicitly selected BYOK uses the business’s own provider key and provider billing. Both follow one company subscription and owner-approved limits.",
      points: ["Pair the WordPress site with its Titan Zero company to share authorised work and customer context.", "AI processing follows the same company budget and per-request or domain limits across eligible connected experiences.", "The business owner sets the monthly AI budget and per-request, domain and action limits.", "AI activity follows company permissions, budget controls, approval rules and an auditable history."],
    },
  ],
};

const team: PluginPageData = {
  path: pluginRoot + "/team",
  eyebrow: "Titan Zero connected capability",
  title: "Team: governed proactive support for business workflows.",
  description: "Team describes proactive Sales, Operations and Finance roles alongside reactive Assistant capabilities, with human oversight and clear operating limits.",
  intro: "Eligible Agent Team workflows follow Titan Zero's company identity, permissions, budgets and receipts. They are not additional WordPress plugins or independent subscriptions outside the Titan Zero plan.",
  actionLabel: "View Titan Zero plan details",
  actionHref: "/pricing",
  referenceLink: { href: pluginReadme, label: "Review connected-service details" },
  sections: [
    {
      title: "Proactive work with oversight",
      description: "The intended Team scope is to prepare and coordinate routine work inside approved boundaries; humans retain consequential decisions and supported availability must be verified.",
      cards: [
        { title: "Sales", description: "Help qualify enquiries, prepare follow-up and support quote workflow decisions." },
        { title: "Operations", description: "Help coordinate bookings, jobs, staff and completion checks." },
        { title: "Finance", description: "Help prepare invoice workflow and surface overdue account follow-up." },
      ],
    },
    {
      title: "Controls and limits",
      description: "Proactive work stays visible and bounded by the business configuration.",
      points: ["Review approvals, activity and receipts in Titan Zero.", "Review available escalation and recovery controls; a local status alone does not establish a provider action was stopped.", "AI use follows owner-set budgets and request limits across connected workflows.", "Team activity, approvals and outcomes stay visible in the Titan Zero business workspace."],
    },
  ],
};

const compatibility: PluginPageData = {
  path: pluginRoot + "/compatibility",
  eyebrow: "Support and compatibility",
  title: "Check your WordPress site before installing.",
  description: "The current plugin readme lists WordPress 6.6 or later and PHP 7.4 or later. It reports testing through WordPress 7.2.",
  intro: "The readme's stable tag is 3.1.0. Check the current package and readme before installation because supported versions can change.",
  actionLabel: "Read installation steps",
  actionHref: pluginRoot + "/installation",
  referenceLink: { href: pluginReadme, label: "Open current compatibility details" },
  sections: [
    {
      title: "Fresh installation",
      description: "Scheduling & Enquiries Manager is a new plugin with its own local records.",
      points: ["Do not install it over Appointment Hour Booking or an earlier Titan Zero booking plugin.", "There is no automatic import of prior bookings, customers or settings in the current release.", "Keep the earlier plugin and its data until you have exported or manually transferred anything you still need.", "Back up the WordPress site before installing or updating a plugin."],
    },
    {
      title: "Other site requirements",
      description: "The WordPress database, mail delivery and any optional external provider setup remain under the site administrator's control.",
      points: ["The booking and portal pages use your WordPress theme.", "Optional third-party services require administrator setup and their own provider terms.", "Titan Zero connection is optional and does not replace local booking operation."],
    },
  ],
};

const installation: PluginPageData = {
  path: pluginRoot + "/installation",
  eyebrow: "Setup guide",
  title: "Install the plugin, set up services and publish bookings.",
  description: "Start with the local WordPress workflow. The plugin does not need another Titan Zero plugin, account or licence key.",
  intro: "This page summarises the current plugin readme. Follow the package's installation and privacy disclosures for the exact release you install.",
  actionLabel: "Check compatibility",
  actionHref: pluginRoot + "/compatibility",
  referenceLink: { href: pluginReadme, label: "Open the full installation guide" },
  sections: [
    {
      title: "A simple setup sequence",
      description: "Prepare your booking workflow before adding it to a live page.",
      points: ["Install the plugin through WordPress or upload its plugin folder from the release package.", "Activate Scheduling & Enquiries Manager; no licence key or other Titan plugin is required.", "Enter business details and services, then configure hours, durations and staff or resource capacity.", "Create a calendar and publish its booking form on a WordPress page or post.", "Use Settings → Booking page and client portal to create or update the customer-facing pages.", "Submit a test booking and check email delivery, availability and customer instructions before publishing."],
    },
    {
      title: "Moving from an older booking plugin",
      description: "The current release does not automatically migrate earlier plugin data.",
      points: ["Do not overwrite Appointment Hour Booking or an earlier Titan Zero booking plugin.", "Bookings, customers and settings remain in the earlier plugin; there is no import tool in the current release.", "Keep a site backup and retain the old plugin until you have handled the records you need."],
    },
  ],
};

const billing: PluginPageData = {
  path: pluginRoot + "/billing",
  eyebrow: "One subscription across the platform",
  title: "The local plugin is free. Connected plans belong to Titan Zero.",
  description: "Scheduling & Enquiries Manager has no separate paid plugin download or local feature lock. Assistant and Team are Titan Zero plan capabilities.",
  intro: "The WordPress plugin remains useful on its own. One company subscription is the commercial authority across app and paired site; connected features follow verified entitlements and owner-approved AI budgets. This page explains capability scope, not a purchase or trial offer.",
  actionLabel: "View Titan Zero plans",
  actionHref: "/pricing",
  sections: [
    {
      title: "Free plugin",
      description: "Use the local booking and enquiry workflow without a subscription.",
      points: ["No licence key, paid plugin tier or cancellation is needed for local use.", "Core booking, customer and service records remain on the WordPress site.", "Free Smart Tasks are deterministic and do not use Titan-hosted AI."],
    },
    {
      title: "Connected Assistant and Team",
      description: "Assistant and Team capabilities follow verified native plan entitlements across the app and paired site; they are not separate plan purchases.",
      points: ["Existing Titan Zero subscription access and cancellation are handled through the business account.", "AI processing is bounded by owner-set monthly business budgets and request or domain limits.", "Eligible managed AI uses Titan Zero’s configured provider funding; explicitly selected BYOK uses the business’s own provider key and provider billing. Both follow one owner-approved company budget and request limits across connected experiences.", "Communications provider accounts are customer-funded and billed directly by the selected provider."],
    },
  ],
};

const faq: PluginPageData = {
  path: pluginRoot + "/faq",
  eyebrow: "Frequently asked questions",
  title: "Questions about the WordPress plugin.",
  description: "Short answers about local setup, data, connected services and moving from an older booking plugin.",
  intro: "For exact external-service disclosures and release notes, use the current plugin readme linked below.",
  actionLabel: "Read installation steps",
  actionHref: pluginRoot + "/installation",
  referenceLink: { href: pluginReadme, label: "See the current plugin FAQ and service disclosures" },
  sections: [
    {
      title: "Using the plugin",
      description: "The local booking workflow is designed to work on its own.",
      cards: [
        { title: "Do I need a Titan Zero account?", description: "No. Local bookings, customers, calendars, rules and reports work on the WordPress site without a Titan Zero account or licence key." },
        { title: "Do customers need to create an account?", description: "No conventional account is required. The client portal uses an emailed one-time sign-in link; check the current readme for expiry and session details." },
        { title: "Does Free send data to hosted AI?", description: "No. Free uses local deterministic Smart Tasks and approved knowledge rules. Optional external services require administrator setup and consent." },
        { title: "Can it import another booking plugin?", description: "Not in the current release. There is no automatic import for earlier bookings, customers or settings." },
        { title: "Are the example service prices in presets real?", description: "No. Preset prices are examples. Review and set your business rates before you publish a booking form." },
        { title: "Where does my subscription work?", description: "Assistant and Team are Titan Zero capabilities. Eligible connected capabilities follow one company subscription, verified entitlement and approved site pairing." },
      ],
    },
  ],
};

const privacy: PluginPageData = {
  path: pluginRoot + "/privacy",
  eyebrow: "Privacy and data handling",
  title: "Your WordPress site keeps control of plugin data.",
  description: "Bookings, customer details and settings are stored in the WordPress database. The plugin does not report usage to Titan Zero by default.",
  intro: "Data can leave the site only for a service an administrator has configured, enabled and disclosed. Review the current field-level disclosures before enabling an external connection.",
  actionLabel: "Review Titan Zero terms",
  actionHref: "/terms",
  referenceLink: { href: pluginReadme, label: "Read current privacy and external-service details" },
  sections: [
    {
      title: "Local by default",
      description: "Standalone booking does not require a remote Titan Zero account.",
      points: ["Customer and booking records are stored in WordPress.", "The plugin does not require a licence key or send usage reports to its author.", "The plugin's WordPress personal-data exporter and eraser cover specified booking and portal data; review the current readme for exact scope and exceptions."],
    },
    {
      title: "Optional connected services",
      description: "External communication, webhooks and Titan Zero connections are administrator-configured and have separate data flows.",
      points: ["Pairing and connected workflows disclose the site information and customer fields that may be sent.", "The site administrator must review the data categories and grant the relevant consent before paid AI processing.", "Provider services have their own terms and privacy disclosures; customer-funded communications are sent through the selected provider.", "Disable or disconnect optional integrations when they are no longer needed."],
    },
  ],
};

const terms: PluginPageData = {
  path: pluginRoot + "/terms",
  eyebrow: "Licence and service terms",
  title: "The plugin licence and connected services are separate.",
  description: "Scheduling & Enquiries Manager is GPL-2.0-only. Local use of the plugin does not require a Titan Zero account, licence key or paid subscription.",
  intro: "Connected Titan Zero services, account access and paid plans are governed by the current Titan Zero terms and the consent shown when a feature is enabled. External providers have their own terms.",
  actionLabel: "Read Titan Zero terms",
  actionHref: "/terms",
  referenceLink: { href: "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html", label: "Read the GPL-2.0 licence" },
  sections: [
    {
      title: "What these pages describe",
      description: "The plugin pages explain the current product scope and direct customers to the applicable legal and provider documents.",
      points: ["The plugin's GPL licence applies to the WordPress software.", "A Titan Zero subscription is separate from local plugin use.", "Provider terms apply to customer-configured communications and other external services.", "Check current plan terms, privacy notices and provider disclosures before enabling a connected feature."],
    },
  ],
};

function PluginPage({ page }: { page: PluginPageData }) {
  return <ProductPage {...page} />;
}

export function PluginSuitePage() { return <PluginPage page={suite} />; }
export function SchedulingPluginPage() { return <PluginPage page={overview} />; }
export function SchedulingPluginFreePage() { return <PluginPage page={free} />; }
export function SchedulingPluginAssistantPage() { return <PluginPage page={assistant} />; }
export function SchedulingPluginTeamPage() { return <PluginPage page={team} />; }
export function SchedulingPluginCompatibilityPage() { return <PluginPage page={compatibility} />; }
export function SchedulingPluginInstallationPage() { return <PluginPage page={installation} />; }
export function SchedulingPluginBillingPage() { return <PluginPage page={billing} />; }
export function SchedulingPluginFaqPage() { return <PluginPage page={faq} />; }
export function SchedulingPluginPrivacyPage() { return <PluginPage page={privacy} />; }
export function SchedulingPluginTermsPage() { return <PluginPage page={terms} />; }
