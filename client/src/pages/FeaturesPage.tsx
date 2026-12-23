import { ProductPage } from "@/components/landing/ProductPage";

export default function FeaturesPage() {
  return <ProductPage path="/features" eyebrow="Titan Zero platform" title="The tools behind a connected cleaning business." description="Manage customers, sales, field work and finance around one service record, with Smart Tasks and governed AI support where they help." intro="Designed for regular domestic, deep, bond or end-of-lease, and commercial cleaning. Workspaces share one native company identity and canonical business records." sections={[
    { title: "Follow the service lifecycle", description: "Keep work connected from first contact to retained customer.", cards: [
      { title: "Enquiry and customer", description: "Record the request, service address, customer relationship and known site details.", points: ["Track conversations and next actions", "Keep service and customer history together"] },
      { title: "Estimate and quote", description: "Prepare a quote with clear scope, options and conditions.", points: ["Budget, Standard and Premium scope options", "Record the accepted version"] },
      { title: "Booking and operations", description: "Schedule accepted service and coordinate staff, capacity and instructions." },
      { title: "Job completion", description: "Capture completion details and supporting evidence.", points: ["Review missing evidence", "Prepare invoice details from completed work"] },
      { title: "Invoice and payment", description: "Prepare customer charges from approved work and record payment outcomes." },
      { title: "Retention", description: "Use reliable service history and customer preferences to support future work." },
    ] },
    { title: "Six business workspaces", description: "Each area has a clear purpose while sharing customer and lifecycle records.", cards: [
      { title: "Command", description: "Urgent work, decisions, approvals and activity." },
      { title: "Customers", description: "Customer details, assets, service history and relationship context." },
      { title: "Sales", description: "Enquiries, estimates, quotes, campaigns and follow-up work." },
      { title: "Operations", description: "Bookings, jobs, staff, routes, field activity and quality." },
      { title: "Finance", description: "Invoices, payments, overdue accounts and profitability." },
      { title: "Intelligence", description: "Smart Tasks, Assistant, Agent Teams, knowledge and governance." },
    ] },
    { title: "Smart Tasks", description: "Bounded routines help teams keep up with everyday work.", points: ["Booking reminders and arrival follow-up", "Quote follow-up when a customer has not responded", "Overdue invoice reminders with payment-state checks", "Job completion review, missing-evidence alerts and invoice preparation"] },
    { title: "One platform for every role", description: "Business, Field and Customer experiences use the same company and service records.", cards: [
      { title: "Business", description: "Manage lifecycle work, decisions, approvals, teams and finances." },
      { title: "Field", description: "Review upcoming jobs, instructions, checklists, directions and evidence." },
      { title: "Customer", description: "Review services, quotes, bookings, invoices and available payment actions." },
    ] },
    { title: "AI with explicit boundaries", description: "Titan Zero is deterministic-first. Paid AI use follows company permissions, budgets and request limits.", points: ["Free Smart Tasks make no Titan-hosted AI calls.", "Assistant supports questions and drafts; users confirm actions through the workflow.", "Team adds proactive Sales, Operations and Finance roles with approval, pause and escalation controls.", "Managed AI and BYOK both use company-set budgets and request limits.", "Outgoing business-money transfers need fresh, exact-transaction owner approval."] },
  ]} />;
}
