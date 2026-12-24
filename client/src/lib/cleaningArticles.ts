export type CleaningArticle = {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  categoryColor: string;
  readTime: string;
  date: string;
  gradient: string;
  author: string;
  authorRole: string;
  content: string;
  image: string;
};

const categoryColor = "bg-[#26313B] text-[#D8E0E9]";
const gradient = "from-slate-700 via-slate-600 to-slate-800";
const date = "Dec 23, 2026";

export const cleaningArticles: CleaningArticle[] = [
  {
    id: "1",
    slug: "start-a-cleaning-business-first-customer",
    title: "A practical path from cleaning skills to your first customer",
    excerpt: "Turn a cleaning business idea into a focused first offer by choosing a service, understanding its costs and planning how to reach suitable customers.",
    category: "Starting out",
    categoryColor,
    readTime: "6 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-residential-sofa.webp",
    content: `
Starting a cleaning business can feel like a long list of decisions. Make the first version manageable: choose a service you can learn and deliver well, define who it is for, and build a simple plan around the first jobs.

## Choose a clear starting service

Decide what work you want to offer and what sits outside the scope. A small, clear offer is easier to describe, quote and deliver consistently. Consider your experience, available time, travel area, equipment and the kinds of customers you can reach.

## Work out what each job needs

List the labour, travel, materials, equipment, insurance and administration involved. Estimate how long the work takes, including setup and pack-up. Treat early estimates as assumptions to check against completed jobs rather than guaranteed rates.

## Make the offer easy to understand

Describe included tasks, exclusions, access needs and how a change to the scope will be agreed. Customers should know what the price covers before work begins.

## Build a repeatable first-job routine

Prepare a way to record the enquiry, confirm the scope, book a time, brief the worker, check the result and follow up. A consistent routine helps you learn from every job and creates a steadier customer experience.

## Review and refine

After each job, compare planned time and costs with what happened. Update your assumptions and service description when the evidence supports a change. Keep a record of the questions customers ask; they often reveal what to clarify in your offer.
`,
  },
  {
    id: "2",
    slug: "cleaning-quotes-clear-scope-pricing",
    title: "Build cleaning quotes around scope, time and real costs",
    excerpt: "A useful cleaning quote explains the work and shows how labour, travel, materials and conditions shape the price.",
    category: "Pricing",
    categoryColor,
    readTime: "5 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-commercial-window.webp",
    content: `
A quote is a promise about the work and its price. Make the service scope clear first, then estimate the resources needed to deliver it.

## Define the work before pricing it

Record the property or site, areas, surfaces, condition, access, timing and requested extras. Where photos or a customer description leave uncertainty, state the assumptions and explain what would require a revised quote.

## Estimate the complete job

Include productive cleaning time, setup, pack-up, travel, site movement, materials and any supervision or equipment costs that apply. Use your own completed-job history to improve the estimate over time.

## Make options meaningfully different

If you offer tiers, explain how the scope, detail or frequency changes between them. A customer should be able to see why one option costs more.

## Show boundaries and changes

List exclusions and note how additional work will be discussed and approved before it is charged. Make payment timing and any legitimate discount terms easy to find.

## Compare estimate with delivery

After completion, compare estimated and actual time, materials, travel and revenue. A difference is useful feedback: it can improve the next quote, expose an unclear scope or show where the service process needs attention.
`,
  },
  {
    id: "3",
    slug: "expand-cleaning-business-new-service",
    title: "Assess a new cleaning service before you add it",
    excerpt: "Evaluate customer demand, staff capability, equipment, safety requirements and capacity before committing to a specialist service.",
    category: "Expansion",
    categoryColor,
    readTime: "6 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-service-expansion.webp",
    content: `
A new service can create a useful revenue stream when it fits your customers and your ability to deliver it. Explore the whole operating requirement before buying equipment or advertising the offer.

## Start with a customer reason

Look at requests from current customers, the types of sites you already visit and the service gaps they mention. Talk to customers to test interest; a potential opportunity is not the same as confirmed demand.

## Check delivery readiness

List the training, practical competency, equipment, consumables, transport, insurance and supervision needed. For specialist work, confirm applicable site rules and manufacturer instructions before setting a procedure.

## Understand the economics

Estimate setup costs, job time, travel, consumables and maintenance. Consider whether existing routes, staff and customer relationships can support the service without disrupting current commitments.

## Prepare the service workflow

Define scope prompts, quote assumptions, job steps, quality checks, evidence and customer handoffs. Train and assess workers appropriately before assigning work that requires verified competency.

## Pilot and learn

Begin with a controlled service scope and a suitable customer. Review actual job time, quality, customer feedback and contribution before expanding the offer. Change the plan when the evidence calls for it.
`,
  },
  {
    id: "4",
    slug: "commercial-cleaning-recurring-quality",
    title: "Make recurring commercial cleaning easier to manage",
    excerpt: "Reliable recurring work depends on clear site instructions, consistent checks, good communication and a way to act on exceptions.",
    category: "Operations",
    categoryColor,
    readTime: "5 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-commercial-office.webp",
    content: `
Recurring commercial work is easier to coordinate when the customer, site, schedule and expected result are recorded together.

## Capture site-specific instructions

Keep authorised contacts, access windows, induction requirements, security steps, service zones and agreed exclusions in a place the assigned team can reach. Review instructions when the site or contract changes.

## Turn scope into a repeatable checklist

Organise tasks by area and frequency. Keep the checklist aligned with the agreed scope and include a way to record blocked access, defects and work that could not be completed.

## Make quality checks useful

Choose checks that reflect the service agreement. When an issue appears, record what happened, who needs to know and what follow-up is agreed.

## Communicate changes clearly

Confirm schedule or scope changes with the authorised customer contact. Keep a record of the change so the team, office and customer work from the same information.

## Review performance with evidence

Compare planned and actual time, repeat exceptions, customer feedback and completion results. Use those records to adjust staffing, service routines and future quotes.
`,
  },
  {
    id: "5",
    slug: "cleaning-staff-training-job-readiness",
    title: "Connect cleaning staff training to the work they perform",
    excerpt: "Training is more useful when course learning, practical assessment, supervisor review and job requirements are clearly distinguished.",
    category: "Training",
    categoryColor,
    readTime: "6 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-residential-sofa.webp",
    content: `
Staff training should help people understand the work, practise relevant procedures and know when to stop and ask for guidance.

## Start with the job requirements

List the tasks, site conditions, equipment and service boundaries a role may involve. Identify where a worker needs introductory learning, supervised practice or a verified competency decision.

## Keep learning and authorisation distinct

Course progress can show what a learner has studied. It does not automatically prove practical competency, accreditation or permission to perform higher-risk work. Record assessment and supervisor decisions separately where required.

## Give workers usable instructions

Provide current procedures, equipment directions, customer scope and site rules before work starts. Make escalation routes clear for unsafe conditions, unknown materials, changed scope or an unexpected result.

## Check learning in practice

Use appropriate observation, questions and job evidence to identify what the worker can do and where support is needed. Record review outcomes and arrange follow-up learning when gaps appear.

## Improve the training loop

Use quality findings and recurring questions to identify unclear instructions or training needs. Update materials through review, and make sure staff can tell which procedure applies to the work in front of them.
`,
  },
  {
    id: "6",
    slug: "cleaning-job-costing-learn-from-actuals",
    title: "Use completed cleaning jobs to improve your cost estimates",
    excerpt: "Comparing planned and actual job data can reveal better assumptions for labour, travel, materials and service profitability.",
    category: "Business planning",
    categoryColor,
    readTime: "5 min read",
    date,
    gradient,
    author: "Titan Zero",
    authorRole: "Cleaning business guide",
    image: "/images/cleaning/cleaning-commercial-window.webp",
    content: `
A cost estimate is a model. It becomes more useful when you compare its assumptions with completed work and record why the results differed.

## Record a consistent set of inputs

For each job, capture the quoted scope, planned labour, travel, materials and other relevant costs. Record actual values using the same units where possible.

## Look for patterns, not one-off noise

A single unusually difficult job may not represent the service. Review a set of comparable jobs and separate differences caused by property condition, travel, access, scope changes or team experience.

## Update one assumption at a time

If actual labour consistently exceeds the estimate, check whether the scope, production assumption, setup time or site movement is responsible. Adjust the assumption that the evidence supports.

## Protect the customer agreement

Use better estimates for future work. If the current job changes materially, explain the change and get approval under the agreed terms before charging for additional scope.

## Keep the feedback loop alive

Review estimated versus actual time, costs, quality and customer outcomes regularly. The aim is a more grounded service model, not a promise that every future job will match an average.
`,
  },
];
