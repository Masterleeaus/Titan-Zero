import { ProductPage } from "@/components/landing/ProductPage";

export default function PricingPage() {
  return <ProductPage
    path="/pricing"
    eyebrow="One platform · one subscription"
    title="Start where you are. Keep one system as your cleaning business grows."
    description="Begin with free learning and business tools. Add reactive assistance or a governed AI workforce through one Titan Zero subscription across the native platform and connected WordPress workflow."
    intro="Free, Assistant and Team give you a clear progression. Managed AI works across Titan Zero and Scheduling & Enquiries Manager, with owner-set business budgets and request limits."
    actionLabel="Choose your pathway"
    actionHref="/start-cleaning-business"
    sections={[
      { title: "Free · Learn and prepare", description: "Build confidence, explore service opportunities and work through the business basics.", points: ["Cleaning learning pathways and practical starter resources.", "Cleaning business calculators for pricing, costs, capacity and revenue planning.", "Standalone WordPress bookings, customers, enquiries and local Smart Tasks.", "A useful way to get started before adding connected assistance."] },
      { title: "Assistant · Get support as you work", description: "Ask for help with the next customer, job or business decision.", points: ["Reactive guidance and drafts grounded in your authorised business context.", "Support for learning, quoting, customer communication, operations and expansion planning.", "One connected subscription across Titan Zero and the WordPress plugin.", "People confirm consequential customer and financial actions."] },
      { title: "Team · Delegate routine coordination", description: "Add a governed AI workforce to Sales, Operations and Finance work.", points: ["Role-based teams coordinate bounded business routines.", "Owner controls for budgets, approvals, pause, stop and escalation.", "Shared activity and receipts across native and connected workflows.", "Scale operations across services, staff and locations."] },
      { title: "One subscription. Managed AI across both.", description: "Keep assistance connected to the same business whether work begins in Titan Zero or on your WordPress site.", points: ["One Titan Zero subscription covers connected native and WordPress experiences.", "Titan Zero manages AI processing; the business sets a monthly budget and request limits.", "Your chosen plan follows the business across connected workflows.", "Local WordPress booking remains independently usable without a Titan Zero subscription."] },
      { title: "Learning and business growth", description: "Use the academy, launch pathway and specialist expansion modules to build a stronger business.", cards: [
        { title: "Start a cleaning business", description: "Plan the offer, costs, pricing and first customers.", href: "/start-cleaning-business" },
        { title: "Train staff", description: "Build service skills and connect learning to operational procedures.", href: "/cleaning-academy" },
        { title: "Expand services", description: "Assess specialist opportunities and prepare the team and operation.", href: "/expand-cleaning-business" },
      ]},
    ]}
  />;
}
