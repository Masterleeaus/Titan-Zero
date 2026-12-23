import { Link } from "wouter";

const productLinks = [
  { href: "/features", label: "Features" },
  { href: "/use-cases", label: "Use cases" },
  { href: "/pricing", label: "Plans" },
  { href: "/integrations", label: "Integrations" },
  { href: "/plugins", label: "WordPress plugins" },
  { href: "/plugins/scheduling-enquiries-manager", label: "Scheduling & Enquiries Manager" },
  { href: "/plugins/scheduling-enquiries-manager/free", label: "Plugin Free" },
  { href: "/plugins/scheduling-enquiries-manager/assistant", label: "Assistant upgrade" },
  { href: "/plugins/scheduling-enquiries-manager/team", label: "Team upgrade" },
  { href: "/plugins/scheduling-enquiries-manager/compatibility", label: "Compatibility" },
  { href: "/plugins/scheduling-enquiries-manager/installation", label: "Installation" },
  { href: "/plugins/scheduling-enquiries-manager/faq", label: "Plugin FAQ" },
  { href: "/plugins/scheduling-enquiries-manager/billing", label: "Plugin billing" },
  { href: "/plugins/scheduling-enquiries-manager/privacy", label: "Plugin privacy" },
  { href: "/plugins/scheduling-enquiries-manager/terms", label: "Plugin terms" },
];

export function Footer() {
  return (
    <footer className="border-t border-[#232A33] bg-[#0B0D10] px-5 py-8 text-[#F0F3F6] sm:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-7">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <a href="https://titanzero.io" aria-label="Titan Zero marketing site" className="inline-flex items-center gap-3">
            <img src="/uploads/logo-1769082641733-518344877.png" alt="" className="h-9 w-auto max-w-[150px] object-contain" />
            <span className="text-sm font-semibold tracking-wide">Titan Zero</span>
          </a>
          <p className="max-w-md text-sm leading-6 text-[#8B95A5]">A connected operating workspace for cleaning businesses, from enquiry through field work and finance.</p>
        </div>
        <div className="flex flex-col gap-4 border-t border-[#232A33] pt-5 sm:flex-row sm:items-center sm:justify-between">
          <nav aria-label="Footer navigation" className="flex flex-wrap gap-x-5 gap-y-3 text-sm text-[#AAB4C0]">
            {productLinks.map((link) => <Link key={link.href} href={link.href} className="hover:text-white">{link.label}</Link>)}
            <Link href="/privacy" className="hover:text-white">Privacy</Link>
            <Link href="/terms" className="hover:text-white">Terms</Link>
          </nav>
          <span className="text-xs text-[#687382]">© {new Date().getFullYear()} Titan Zero</span>
        </div>
      </div>
    </footer>
  );
}

export default Footer;
