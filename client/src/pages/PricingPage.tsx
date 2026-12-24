import { ProductPage } from "@/components/landing/ProductPage";
import { marketingPlans } from "@/lib/marketing-plans";

export default function PricingPage() {
  return <ProductPage
    path="/pricing"
    eyebrow="One platform · one company subscription"
    title="Explore the operating scope that fits your cleaning business."
    description="Start with independent local Smart Tasks, then explore the right operating scope as your business grows."
    intro="Five commercial segments describe the scope of each business. Assistant and Team are AI capabilities, not separate purchases. These descriptions explain business scope; they are not purchase or trial offers."
    actionLabel="Explore the free plugin"
    actionHref="/plugins/scheduling-enquiries-manager/free"
    sections={[
      { title: "Five business segments", description: "Free — Smart Tasks, Solo Operator, Small Team, Large Team and Multi-Location / Multi-Site cover different business sizes and operating needs.", cards: marketingPlans.map(plan => ({ title: plan.name, description: plan.detail })) },
      { title: "One company subscription, shared AI controls", description: "One subscription is the intended commercial authority across the native platform and paired WordPress site. Eligible managed AI uses Titan Zero’s configured provider funding; explicitly selected BYOK uses the business’s own provider key and provider billing. Both follow one owner-approved monthly company budget and request limits.", points: ["Local WordPress bookings and records remain independent of paid access.", "Connected features require site consent, verified entitlement and relevant permissions.", "Assistant handles reactive questions and drafts; Team coordinates approved, scoped routines.", "Missing budget, permission or approval stops the affected AI action. Outgoing money transfers always require fresh exact-transaction owner approval."] },
      { title: "Learn, launch and expand", description: "Find the right starting point for the services you offer and the customers you serve.", cards: [
        { title: "Start a cleaning business", description: "Plan the offer, costs and first customers.", href: "/start-cleaning-business" },
        { title: "Explore training", description: "Review the 23 cleaning and adjacent service tracks.", href: "/cleaning-academy" },
        { title: "Expand services", description: "Assess specialist opportunities and delivery readiness.", href: "/expand-cleaning-business" },
      ]},
    ]}
  />;
}
