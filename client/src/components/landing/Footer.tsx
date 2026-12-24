import { Link } from "wouter";
import { useBranding } from "@/components/BrandingProvider";

const productLinks = [
  { href: "/start-cleaning-business", label: "Start a cleaning business" },
  { href: "/cleaning-academy", label: "Cleaning Academy" },
  { href: "/cleaning-opportunities", label: "Cleaning opportunities" },
  { href: "/expand-cleaning-business", label: "Expand your business" },
  { href: "/cleaning-business-software", label: "Cleaning business software" },
  { href: "/ai-for-cleaning-businesses", label: "AI for cleaning businesses" },
  { href: "/features", label: "Platform features" },
  { href: "/use-cases", label: "Use cases" },
  { href: "/pricing", label: "Plans" },
  { href: "/integrations", label: "Integrations" },
  { href: "/cleaning", label: "Cleaning guides" },
  { href: "/cleaning/tools", label: "Cleaning business tools" },
  { href: "/cleaning/training", label: "Staff training and AI knowledge" },
];

const pluginLinks = [
  { href: "/plugins", label: "Plugin suite" },
  { href: "/plugins/scheduling-enquiries-manager", label: "Scheduling & Enquiries Manager" },
  { href: "/plugins/scheduling-enquiries-manager/free", label: "Free plugin" },
  { href: "/plugins/scheduling-enquiries-manager/assistant", label: "Assistant upgrade" },
  { href: "/plugins/scheduling-enquiries-manager/team", label: "Team upgrade" },
];

const helpLinks = [
  { href: "/plugins/scheduling-enquiries-manager/installation", label: "Installation" },
  { href: "/plugins/scheduling-enquiries-manager/compatibility", label: "Compatibility" },
  { href: "/plugins/scheduling-enquiries-manager/faq", label: "Plugin FAQ" },
  { href: "/plugins/scheduling-enquiries-manager/billing", label: "Billing and availability" },
  { href: "/plugins/scheduling-enquiries-manager/privacy", label: "Plugin privacy" },
  { href: "/plugins/scheduling-enquiries-manager/terms", label: "Plugin terms" },
  { href: "/privacy", label: "Titan Zero privacy" },
  { href: "/terms", label: "Titan Zero terms" },
  { href: "/cookies", label: "Titan Zero cookies" },
];

function LinkList({ title, links }: { title: string; links: Array<{ href: string; label: string }> }) {
  return <div>
    <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8B95A5]">{title}</h2>
    <ul className="mt-3 space-y-2">
      {links.map(link => <li key={link.href}><Link href={link.href} className="text-sm text-[#AAB4C0] hover:text-white">{link.label}</Link></li>)}
    </ul>
  </div>;
}

export function Footer() {
  const { branding } = useBranding();
  const logo = branding.logo_url_dark || branding.logo_url || "/uploads/logo-1769082641733-518344877.png";

  return (
    <footer className="border-t border-[#232A33] bg-[#0B0D10] px-5 py-10 text-[#F0F3F6] sm:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <Link href="/" aria-label="Titan Zero home" className="inline-flex items-center gap-3 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4">
            <img src={logo} alt={branding.app_name || "Titan Zero"} className="h-9 w-auto max-w-[150px] object-contain" />
            <span className="text-sm font-semibold tracking-wide">Titan Zero</span>
          </Link>
          <p className="max-w-md text-sm leading-6 text-[#8B95A5]">A connected operating workspace for cleaning businesses, from enquiry through field work and finance.</p>
        </div>
        <nav aria-label="Footer navigation" className="grid gap-7 border-t border-[#232A33] pt-6 sm:grid-cols-2 lg:grid-cols-3">
          <LinkList title="Product" links={productLinks} />
          <LinkList title="WordPress plugin" links={pluginLinks} />
          <LinkList title="Support and policies" links={helpLinks} />
        </nav>
        <div className="border-t border-[#232A33] pt-5 text-xs text-[#687382]">© {new Date().getFullYear()} Titan Zero</div>
      </div>
    </footer>
  );
}

export default Footer;
