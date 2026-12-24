import { ProductPage } from "@/components/landing/ProductPage";

export default function IntegrationsPage() {
  return <ProductPage path="/integrations" eyebrow="Connections and data" title="Connect the tools your cleaning business already uses." description="Titan Zero keeps its native customer and service records authoritative, and connects external services through configured, verified integrations." intro="Connector availability depends on the provider, account setup, permissions and current release status. An unconfigured provider is not presented as active." actionLabel="Discuss an integration" actionHref="/contact" sections={[
    { title: "One native operating platform", description: "Core business workflows share company identity, permissions and canonical records inside Titan Zero.", points: ["Customer, enquiry, quote, booking, job, invoice and payment work follows a shared service lifecycle.", "Connected systems use explicit company and site binding, scoped permissions and clear record ownership.", "An uncertain connection does not silently create a second copy of a business record."] },
    { title: "Scheduling & Enquiries Manager for WordPress", description: "The independent plugin provides a local-first route for WordPress sites that need reception, enquiries, customers and bookings.", cards: [
      { title: "Use it independently", description: "Keep local scheduling and enquiry workflows in WordPress without a Titan Zero account." },
      { title: "Connect when needed", description: "Pair a verified WordPress site with its Titan Zero company to use supported native services." },
      { title: "Protect the connection", description: "Connection setup uses explicit consent, scoped access and a clear authority model." },
    ] },
    { title: "Communications and AI providers", description: "Connect provider accounts owned and funded by your business, with usage bounded by your configured controls.", points: ["Communications services are customer-owned and billed directly by the provider.", "Managed AI or explicitly selected BYOK follows one approved company budget and verified provider entitlement; no default AI allowance is implied.", "Set monthly business budgets and request or domain limits before AI processing.", "Specific providers and features appear as available only when configured and verified."] },
  ]} />;
}
