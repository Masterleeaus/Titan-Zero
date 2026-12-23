import { ProductPage } from "@/components/landing/ProductPage";

type Page = Parameters<typeof ProductPage>[0];

const pages: Page[] = [
  {
    path: "/cleaning",
    eyebrow: "Titan Zero · cleaning businesses",
    title: "A practical operating system for cleaning businesses.",
    description: "Manage cleaning enquiries, quotes, recurring visits, field work and payment follow-up in one connected workspace.",
    intro: "Titan Zero is built for cleaning operators. Use these guides to improve day-to-day service delivery, then see how the platform connects the work.",
    actionLabel: "Explore Titan Zero",
    actionHref: "/features",
    sections: [
      { title: "Cleaning work, connected", description: "Keep the customer promise and the job record aligned from first contact to completion.", cards: [
        { title: "Quote with a clear scope", description: "Record rooms, condition, frequency, access and requested extras before confirming the service.", href: "/cleaning/quoting" },
        { title: "Deliver a repeatable clean", description: "Use room and task checklists, capture completion evidence and record exceptions.", href: "/cleaning/checklists" },
        { title: "Protect job margin", description: "Compare expected labour, travel and supply use with actual job outcomes.", href: "/cleaning/job-costing" },
      ]},
      { title: "Guides for cleaning operators", description: "Practical material focused on residential and commercial cleaning workflows.", cards: [
        { title: "Staff training", description: "Explore the 23-track cleaning course programme and how approved lessons can support staff and AI.", href: "/cleaning/training" },
        { title: "Cleaning pricing", description: "Build a consistent price from time, condition, scope and service frequency.", href: "/cleaning/pricing" },
        { title: "Recurring services", description: "Plan repeat visits and understand how retention affects revenue and capacity.", href: "/cleaning/recurring-services" },
        { title: "Route and capacity planning", description: "Account for travel, service duration and the shape of your working day.", href: "/cleaning/route-planning" },
        { title: "Enquiry and quote follow-up", description: "Respond promptly, keep the next action visible and stop when the customer declines.", href: "/cleaning/follow-up" },
      ]},
    ],
  },
  {
    path: "/cleaning/pricing",
    eyebrow: "Cleaning business guide",
    title: "Set cleaning prices from scope, time and condition.",
    description: "A cleaning price should reflect what the team will do, how long it should take, site condition, travel and the service frequency.",
    intro: "Use a consistent estimate method and make assumptions visible. Confirm uncertain conditions before promising a fixed price.",
    actionLabel: "See Titan Zero features",
    actionHref: "/features",
    sections: [
      { title: "Build the estimate", description: "Start with the work and the resources it consumes.", points: ["List rooms, surfaces and requested tasks.", "Estimate labour time using your own observed production rates.", "Add setup, access, travel and site movement time.", "Include consumables and equipment costs using a consistent method.", "Apply any recurring-service or route-density adjustment explicitly."]},
      { title: "Make the quote understandable", description: "A clear offer states the service, assumptions and limits.", points: ["Separate the first clean from the recurring maintenance price when the condition differs.", "Show optional extras as separate scope and price lines.", "Describe exclusions and how an out-of-scope request is approved.", "Use a condition band or request photos when an on-site assessment is not available."]},
      { title: "Useful platform workflow", description: "Keep enquiry, service details and quote follow-up connected to the customer record.", cards: [{ title: "Titan Zero", description: "Connect customer, quote and job workflows in the cleaning business workspace.", href: "/features" }]},
    ],
  },
  {
    path: "/cleaning/quoting",
    eyebrow: "Cleaning business guide",
    title: "Prepare cleaning quotes with a specific, reviewable scope.",
    description: "Capture the property, requested clean, condition and access details so the customer and cleaning team understand the same service.",
    intro: "A quote guide is not a live calculator. Use your business's rates and confirm uncertain work before accepting a fixed scope.",
    actionLabel: "Explore the platform",
    actionHref: "/features",
    sections: [
      { title: "Gather the details", description: "Ask for the information that changes effort and price.", points: ["Property type, approximate size and room count.", "Standard, deep, end-of-lease or another defined clean type.", "Current condition and any heavy-soil or restoration areas.", "Access, parking, pets, security and time restrictions.", "Optional extras such as oven, fridge, internal windows or blinds."]},
      { title: "State what is included", description: "List tasks and boundaries in plain language.", points: ["Describe included rooms and tasks.", "Name exclusions such as external glass or specialist restoration.", "Give a process for approving extra work and cost.", "Record whether the quote is conditional on photos or a site visit."]},
      { title: "Move from quote to visit", description: "Accepted scope should be easy for the team to use on the job.", cards: [{ title: "Scheduling & Enquiries Manager", description: "Capture service enquiries and bookings in WordPress, then connect supported workflows to Titan Zero.", href: "/plugins/scheduling-enquiries-manager" }]},
    ],
  },
  {
    path: "/cleaning/job-costing",
    eyebrow: "Cleaning business guide",
    title: "Check cleaning job profitability against actual effort.",
    description: "Compare quoted labour and costs with actual time, travel, supplies and rework to find where a service is performing differently than expected.",
    intro: "Track the same cost categories consistently. Review patterns across comparable jobs before changing a price or production standard.",
    actionLabel: "Explore Titan Zero",
    actionHref: "/features",
    sections: [
      { title: "Record the job drivers", description: "Use a small, repeatable set of measures.", points: ["Estimated and actual productive labour time.", "Travel and setup time.", "Consumables and equipment allocation.", "Scope changes, access delays and rework.", "Quoted value and collected revenue."]},
      { title: "Review the variance", description: "Look for causes the business can act on.", points: ["Compare similar property and clean types.", "Separate under-scoped work from slower-than-expected production.", "Identify repeat access or travel issues.", "Update future estimates only after reviewing enough comparable jobs."]},
    ],
  },
  {
    path: "/cleaning/checklists",
    eyebrow: "Cleaning business guide",
    title: "Use cleaning checklists to make scope and completion visible.",
    description: "Organise tasks by room or service type, record exceptions, and give the team a consistent way to confirm work is complete.",
    intro: "A checklist supports quality control but does not replace staff judgement, customer instructions or product label requirements.",
    actionLabel: "Explore Titan Zero",
    actionHref: "/features",
    sections: [
      { title: "Design a useful checklist", description: "Make every item observable and connected to the agreed service.", points: ["Group tasks by room, area or service package.", "Distinguish required tasks from optional extras.", "Include access or customer-specific instructions where appropriate.", "Allow staff to record blocked, unsafe or out-of-scope work."]},
      { title: "Close the job clearly", description: "A good completion record helps with customer communication and follow-up.", points: ["Record completion status and exceptions.", "Attach evidence only where appropriate and authorised.", "Prepare a concise customer completion summary.", "Flag missing evidence or invoice preparation for staff review."]},
    ],
  },
  {
    path: "/cleaning/recurring-services",
    eyebrow: "Cleaning business guide",
    title: "Plan recurring cleaning around retention and real capacity.",
    description: "Recurring visits can support predictable work when service intervals, customer changes and team capacity are managed together.",
    intro: "Forecasts are planning aids. Base them on your current customers, cancellation patterns, visit frequency and delivery capacity.",
    actionLabel: "Explore Titan Zero",
    actionHref: "/features",
    sections: [
      { title: "Keep the schedule reliable", description: "Make the next visit and customer preference easy to verify.", points: ["Record the service interval and preferred day or window.", "Confirm access arrangements and recurring scope.", "Track pauses, cancellations and requested changes.", "Review upcoming workload before adding new recurring commitments."]},
      { title: "Measure recurring service health", description: "Use operational measures that connect revenue and delivery.", points: ["Active recurring customers and scheduled visits.", "Retention, pauses and cancellations over time.", "Contribution after labour, travel and supplies.", "Available capacity by team, day and service area."]},
    ],
  },
  {
    path: "/cleaning/route-planning",
    eyebrow: "Cleaning business guide",
    title: "Plan cleaning routes around service time and travel.",
    description: "A workable cleaning schedule accounts for job duration, travel, access windows, team availability and the service area.",
    intro: "Route estimates should be checked against real travel and site conditions. Avoid promising arrival times that depend on unverified assumptions.",
    actionLabel: "Explore Titan Zero",
    actionHref: "/features",
    sections: [
      { title: "Build a realistic day", description: "Plan the whole visit, not only the time spent cleaning.", points: ["Include travel between sites and parking or access time.", "Allow for setup, pack-down and equipment movement.", "Respect customer time windows and staff availability.", "Group nearby work only when the service promise remains achievable."]},
      { title: "Learn from completed visits", description: "Use actuals to improve future schedules.", points: ["Compare planned and actual arrival and finish times.", "Record delays and access issues.", "Review travel cost and productive utilisation together.", "Adjust service areas and buffers when repeated data supports a change."]},
    ],
  },
  {
    path: "/cleaning/follow-up",
    eyebrow: "Cleaning business guide",
    title: "Follow up cleaning enquiries and quotes with clear next steps.",
    description: "A simple follow-up process helps prevent missed enquiries and unanswered quotes while respecting customer preferences.",
    intro: "Use consent-aware channels, keep messages factual and stop when the customer declines or asks not to be contacted.",
    actionLabel: "See scheduling plugin",
    actionHref: "/plugins/scheduling-enquiries-manager",
    sections: [
      { title: "Enquiry response", description: "Give each new request an owner and a useful next action.", points: ["Acknowledge the request and confirm the service area.", "Ask only for missing information needed to scope the clean.", "Set an expected response time and record the outcome.", "Escalate urgent or unusual requests for staff review."]},
      { title: "Quote follow-up", description: "Keep follow-up short, helpful and finite.", points: ["Confirm the customer received the quote.", "Offer to clarify the scope or available appointment windows.", "Use a small number of planned reminders.", "Close the follow-up when the customer declines or does not wish to be contacted."]},
    ],
  },,

  {
    path: "/cleaning/training",
    eyebrow: "Cleaning staff learning and AI knowledge",
    title: "Cleaning training for staff, with approved course knowledge available to AI.",
    description: "Titan Zero is bringing role-relevant cleaning courses into one learning programme for staff and a governed knowledge source for the platform's AI.",
    intro: "The programme scope is 23 course tracks: 15 core cleaning courses and eight adjacent services. Skilled's current repository documents draft cleaning lessons and staging briefs; the course import, expert review and publication must be completed before the content is represented as live staff training.",
    actionLabel: "Explore cleaning workflows",
    actionHref: "/cleaning",
    sections: [
      {
        title: "Core cleaning courses",
        description: "The 15 core tracks cover day-to-day cleaning, specialist methods, site types and customer environments.",
        points: [
          "Residential cleaning",
          "Commercial and office cleaning",
          "Bond and end-of-lease cleaning",
          "Post-construction cleaning",
          "Construction-site clean-up",
          "Strata and common-area cleaning",
          "Hard-floor care",
          "Carpet and upholstery cleaning",
          "Window cleaning at all heights",
          "Pressure cleaning at all heights",
          "Roof soft washing",
          "Solar-panel cleaning",
          "Healthcare cleaning, including NDIS homes",
          "Medical-equipment cleaning: external surfaces only",
          "Short-stay turnover cleaning"
        ]
      },
      {
        title: "Adjacent service courses",
        description: "Eight related service tracks support cleaning businesses that offer complementary work.",
        points: [
          "Car detailing",
          "Appliance cleaning: external and accessible parts only",
          "Stone and terrazzo care and restoration",
          "Garden maintenance and clean-ups",
          "Real-estate portfolio management",
          "Pool and spa servicing",
          "Pond and water-feature maintenance",
          "Aquarium maintenance"
        ]
      },
      {
        title: "What staff training is designed to include",
        description: "The source curriculum uses structured instruction and practice, with assessment records kept separate from learner-facing lesson material.",
        points: [
          "Course lessons organised into modules and service-specific learning outcomes.",
          "Practical procedures, worked examples and guided practice for the relevant service context.",
          "Knowledge checks with explanations and trainer-only answer keys.",
          "Practical assessment criteria, evidence requirements and trainer feedback where the course includes them.",
          "Clear limits and escalation points for specialist, elevated, healthcare and equipment-related work.",
          "Completion and competency status based on approved assessment, not AI confidence or lesson access alone."
        ]
      },
      {
        title: "How Titan Zero AI uses the course information",
        description: "AI can retrieve approved, published course lessons as context for relevant staff questions and workflow assistance.",
        points: [
          "The course material acts as a governed knowledge source; this is retrieval-grounded assistance, not a claim that model weights have been fine-tuned on every course.",
          "Responses should stay within the approved lesson content, show uncertainty when the source does not answer, and direct staff to a trainer or supervisor for judgement calls.",
          "AI support does not certify a worker, replace practical assessment or authorise unsafe, regulated or out-of-scope work.",
          "Assessment answer keys and assessor-only material remain separate from learner-facing answers.",
          "Access follows the business, user role, course publication and platform permissions."
        ]
      },
      {
        title: "Import and review status",
        description: "Course scope and learner readiness are different milestones.",
        points: [
          "The Skilled repository currently describes cleaning lesson files as draft/staging content and records that they were not yet imported into PostgreSQL or published as learner-ready courses.",
          "Some lessons still need subject-matter review, missing learning outcomes and reconciliation against the wider lesson briefs.",
          "Titan Zero should expose a course only after its content, placement, assessment boundaries and AI retrieval index have passed the required review and release checks.",
          "Handyman and general property-maintenance training are excluded from this 23-track cleaning programme."
        ]
      }
    ],
    referenceLink: { href: "https://github.com/Masterleeaus/Skilled/blob/Main/SKILLED-CLEANING-LESSONS.md", label: "Review the Skilled cleaning curriculum status" }
  },
];

export function CleaningHubPage() { return <ProductPage {...pages[0]} />; }
export function CleaningPricingPage() { return <ProductPage {...pages[1]} />; }
export function CleaningQuotingPage() { return <ProductPage {...pages[2]} />; }
export function CleaningJobCostingPage() { return <ProductPage {...pages[3]} />; }
export function CleaningChecklistsPage() { return <ProductPage {...pages[4]} />; }
export function CleaningRecurringPage() { return <ProductPage {...pages[5]} />; }
export function CleaningRoutePlanningPage() { return <ProductPage {...pages[6]} />; }
export function CleaningFollowUpPage() { return <ProductPage {...pages[7]} />; }
export function CleaningTrainingPage() { return <ProductPage {...pages[8]} />; }
