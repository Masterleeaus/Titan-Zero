import { ProductPage } from "@/components/landing/ProductPage";
import { cleaningServices } from "@/pages/CleaningTools";
type Page = Parameters<typeof ProductPage>[0];

const start: Page = { path: "/start-cleaning-business", eyebrow: "Launch a cleaning business", title: "Start a cleaning business with a plan that reaches the first customer.", description: "Learn the work, choose a service, understand startup costs, set a viable price and build the operating routine for your first jobs.", intro: "Titan Zero connects specialist learning, business setup guidance, customer acquisition and day-to-day operations.", actionLabel: "Build your first business plan", actionHref: "/cleaning/tools/cash-flow", sections: [
{ title: "A path from idea to first job", description: "Move through the decisions in a useful order.", cards: [
{ title: "Learn the service", description: "Choose a cleaning pathway and build practical knowledge.", href: "/cleaning-academy" },
{ title: "Check the business model", description: "Estimate equipment, startup costs, pricing and delivery capacity.", href: "/cleaning/tools/service-pricing" },
{ title: "Find your first customers", description: "Define customers, service area, offer and outreach plan.", href: "/cleaning-opportunities" },
{ title: "Set up to deliver", description: "Prepare services, quote scope, booking, checklists and follow-up.", href: "/cleaning-business-software" }]},
{ title: "Build your launch plan", description: "Connect practical business decisions before committing to a service.", points: ["Select a service and customer segment that fit your skills, location and resources.", "List equipment, supplies, transport, insurance and other setup requirements to verify.", "Set pricing from productive time, costs, travel and a sustainable margin.", "Prepare service descriptions, quote terms and an initial customer acquisition plan.", "Organise bookings, job instructions, quality checks and payment follow-up."]},
]};

const academy: Page = { path: "/cleaning-academy", eyebrow: "Titan Zero Academy", title: "Learn professional cleaning and turn knowledge into business capability.", description: "Build practical skills, train a team and prepare to offer specialist services as your business grows.", intro: "23 course tracks connect technical learning with business setup, quoting, service procedures, quality and ongoing operations.", actionLabel: "Explore the 23 course tracks", actionHref: "/cleaning/training", sections: [
{ title: "Training connected to the work", description: "Course knowledge supports learning, practical application and business readiness.", points: ["Structured lessons, worked examples and guided practice.", "Knowledge checks, practical assessment criteria and trainer feedback.", "Equipment, consumables and setup considerations for each service.", "Pricing, quoting, procedures, quality checks and customer communication.", "Staff competency records that inform appropriate job assignment.", "Course knowledge available to Titan Zero AI as context for staff guidance and business planning."]},
{ title: "Learn a service or prepare to expand", description: "Start with your first cleaning offer or choose a service that fits your customers and equipment.", cards: [
{ title: "Core cleaning courses", description: "Residential, commercial, bond, post-construction, strata, floors, carpets, windows, pressure, roof, solar, healthcare, equipment and short-stay services.", href: "/cleaning/training" },
{ title: "Adjacent service courses", description: "Car detailing, appliances, stone and terrazzo, garden services, real-estate portfolios, pools, ponds and aquariums.", href: "/cleaning-opportunities" }]}
]};

const expand: Page = { path: "/expand-cleaning-business", eyebrow: "Grow your cleaning business", title: "Enter a new cleaning market with a complete expansion pathway.", description: "Assess the opportunity, train your team, confirm equipment and safety requirements, set up the offer, win customers and prepare operations.", intro: "Titan Zero connects specialist knowledge with the business systems needed to make a new service deliverable.", actionLabel: "Explore cleaning opportunities", actionHref: "/cleaning-opportunities", sections: [
{ title: "Your expansion pathway", description: "Move from an idea to a service you can scope, quote, sell and deliver.", cards: [
{ title: "Assess business fit", description: "Review customers, service area, capacity, equipment and financial readiness." },
{ title: "Build capability", description: "Map training and staff competency requirements." },
{ title: "Verify requirements", description: "Check manufacturer instructions, insurance, site rules and specialist safety needs." },
{ title: "Configure the service", description: "Set service details, pricing, quote options, checklists and quality standards." },
{ title: "Prepare to sell", description: "Create proposals, service content and customer acquisition campaigns." },
{ title: "Activate operations", description: "Assign qualified staff, schedule work, capture evidence and monitor profitability." }]},
{ title: "Expansion follows real readiness", description: "A service becomes deliverable when people, equipment, procedures and commercial terms align.", points: ["Compare demand with customers and locations already served.", "Estimate investment and operating costs before purchasing equipment.", "Set competency and supervision requirements before assigning work.", "Use site rules and manufacturer directions for specialist and healthcare environments.", "Track job time, consumables, quality results and margin to refine the service."]}
]};

const opportunities: Page = { path: "/cleaning-opportunities", eyebrow: "Discover your next service", title: "Explore cleaning services that can grow your business.", description: "Compare specialist cleaning and adjacent services, then plan the training, equipment, pricing, marketing and operating steps to offer them.", intro: "Use customer relationships, location, staff capability, equipment and capacity to decide which opportunities fit.", actionLabel: "Start an expansion plan", actionHref: "/expand-cleaning-business", sections: [
{ title: "Explore the service catalogue", description: "Each service opens a tailored planning workspace with scope prompts, an estimate and a printable checklist.", cards: cleaningServices.map(s => ({ title: s.name, description: s.summary, href: "/cleaning/services/" + s.slug })) },
{ title: "Pilot pathways", description: "Start with a familiar service, build a recurring commercial offer, or add a complementary specialist capability.", cards: [
{ title: "Residential cleaning", description: "Build an offer around repeat visits, property scope and customer priorities.", href: "/cleaning/services/residential" },
{ title: "Commercial cleaning", description: "Plan site access, recurring service, staff coverage and quality checks.", href: "/cleaning/services/commercial-office" },
{ title: "Carpet and upholstery", description: "Assess training, equipment, service area, quoting and follow-on opportunities.", href: "/cleaning/services/carpet-upholstery" }]}
]};

const software: Page = { path: "/cleaning-business-software", eyebrow: "Titan Zero platform", title: "One system to learn, launch, operate and grow a cleaning business.", description: "Connect customer development, training, service delivery, business operations and intelligent assistance.", intro: "Use Titan Zero directly, or connect the independent WordPress scheduling plugin when your website is a key reception channel.", actionLabel: "See platform features", actionHref: "/features", sections: [
{ title: "A workspace for every stage", description: "Start from the customer's goal, then grow into the same connected platform.", cards: [
{ title: "Learn and launch", description: "Choose a service, build professional skills and prepare the business foundation.", href: "/start-cleaning-business" },
{ title: "Operate", description: "Connect customers, quotes, bookings, jobs, quality and finance.", href: "/features" },
{ title: "Expand", description: "Plan new service lines with course knowledge, cost models and operational setup.", href: "/expand-cleaning-business" },
{ title: "Automate and scale", description: "Use Smart Tasks and governed AI workforce roles across routine work and multiple teams.", href: "/ai-for-cleaning-businesses" }]},
{ title: "Business, field and customer experiences", description: "Give each person the workspace and information they need.", points: ["Owners coordinate decisions, customers, sales, operations and finance.", "Field staff see visits, instructions, checklists and completion work.", "Customers use clear service, quote, booking and payment interactions.", "One business record connects work across these experiences."]},
{ title: "Website booking when you need it", description: "Scheduling & Enquiries Manager gives WordPress sites a local booking and enquiry workflow, with an optional Titan Zero connection.", cards: [{ title: "Scheduling & Enquiries Manager", description: "Configure services, capacity, booking forms, a customer portal and local Smart Tasks.", href: "/plugins/scheduling-enquiries-manager" }]}
]};

const ai: Page = { path: "/ai-for-cleaning-businesses", eyebrow: "Titan Zero Intelligence", title: "AI that understands cleaning work and helps the business grow.", description: "Connect specialist training, business context and operational data so AI can guide staff, support service expansion and take on bounded routine work.", intro: "Titan Zero Intelligence combines curriculum knowledge, deterministic business rules, decision tools and governed AI workforce roles.", actionLabel: "Explore the Academy", actionHref: "/cleaning-academy", sections: [
{ title: "From knowledge to operational help", description: "Apply specialist knowledge where it can change a business outcome.", cards: [
{ title: "Staff guidance", description: "Use course knowledge to answer service questions and point to procedures or supervisor review." },
{ title: "Quoting and delivery", description: "Apply service scope, production assumptions, cost data and quality procedures." },
{ title: "Business mentoring", description: "Help owners assess startup decisions, pricing, acquisition plans and operating capacity." },
{ title: "Expansion advice", description: "Compare services with customers, location, equipment, staff competency and capacity." }]},
{ title: "A workforce that follows business controls", description: "AI roles work within company permissions, budgets and approval rules.", points: ["Deterministic workflows handle supported structured decisions without unnecessary AI calls.", "Assistant responds when a person asks for guidance or a draft.", "Agent Teams coordinate bounded Sales, Operations and Finance routines.", "Owners can review assumptions, approve consequential steps and pause or stop automated work.", "Training or AI guidance does not certify a person for regulated or specialist work."]}
]};

export function StartCleaningBusinessPage() { return <ProductPage {...start} />; }
export function CleaningAcademyPage() { return <ProductPage {...academy} />; }
export function ExpandCleaningBusinessPage() { return <ProductPage {...expand} />; }
export function CleaningOpportunitiesPage() { return <ProductPage {...opportunities} />; }
export function CleaningBusinessSoftwarePage() { return <ProductPage {...software} />; }
export function AIForCleaningBusinessesPage() { return <ProductPage {...ai} />; }
