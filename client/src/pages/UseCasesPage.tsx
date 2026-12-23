import { ProductPage } from "@/components/landing/ProductPage";

export default function UseCasesPage() {
  return <ProductPage path="/use-cases" eyebrow="Cleaning business workflows" title="Built around the way cleaning work is sold and delivered." description="From a one-off deep clean to a recurring commercial contract, keep the customer request, service scope, team work and payment linked." intro="Examples describe workflows, not guaranteed availability, quote values or service outcomes. Those depend on your business records and configured operations." sections={[
    { title: "Cleaning services", description: "Use service-specific scope and handoffs while keeping one operating record.", cards: [
      { title: "Regular domestic cleaning", description: "Manage repeat visits, access notes and agreed service details.", image: "/images/titan-zero-domestic.webp", imageAlt: "Professional cleaning a sofa in a residential living room" },
      { title: "Deep and end-of-lease cleaning", description: "Capture property condition, requested areas, access details and completion evidence.", image: "/images/titan-zero-deep-clean.webp", imageAlt: "Cleaning team completing a detailed clean in a bright apartment" },
      { title: "Commercial cleaning", description: "Coordinate site contacts, access instructions, recurring bookings and quality checks.", image: "/images/titan-zero-commercial.webp", imageAlt: "Cleaner maintaining a modern shared office lobby" },
    ] },
    { title: "From customer request to paid work", description: "Keep each step attached to the same customer and service.", points: ["Qualify the enquiry and record the customer", "Prepare the estimate and quote with clear inclusions", "Confirm the booking and assign the job", "Review completion evidence and quality", "Prepare the invoice, record payment and follow up appropriately"] },
    { title: "Keep estimates and commitments grounded", description: "Use current site information and business availability to shape the service.", points: ["Treat remote photos as pre-qualification evidence when a site visit is needed.", "State quote assumptions, exclusions and changes clearly.", "Offer scheduling choices only against real team capacity.", "Pause follow-up when payment, consent or a customer dispute needs review."] },
  ]} actionLabel="Start with Titan Zero" />;
}
