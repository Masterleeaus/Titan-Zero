/**
 * ============================================================
 * © 2026 Titan Zero
 * Original Author: BTPL Engineering Team
 * Website: https://titanzero.io
 * Contact: Titan Zero contact form
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */
import { Button } from "@/components/ui/button";
import { ArrowLeft, Sparkles } from "lucide-react";
import { Link, useLocation } from "wouter";
import { SEOHead } from "@/components/landing/SEOHead";
import { useBranding } from "@/components/BrandingProvider";

export default function PrivacyPolicy() {
  const [, setLocation] = useLocation();
  const { branding, currentLogo } = useBranding();

  return (
    <div className="dark min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
      <SEOHead title="Privacy Policy" description="Information about privacy policy for Titan Zero." ogSiteName="Titan Zero" noIndex noFollow />
      <nav className="border-b bg-background sticky top-0 z-50 backdrop-blur-md bg-background/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-20">
            <Link href="/" aria-label="Titan Zero home" className="flex items-center gap-2 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4">
              {currentLogo ? (
                <img src={currentLogo} alt={branding.app_name} className="h-10 w-auto max-w-[180px] object-contain" data-testid="img-policy-logo" />
              ) : (
                <>
                  <div className="h-10 w-10 rounded-xl bg-slate-900 flex items-center justify-center">
                    <Sparkles className="h-6 w-6 text-white" />
                  </div>
                  <span className="text-2xl font-bold">{branding.app_name}</span>
                </>
              )}
            </Link>
            <Button variant="ghost" onClick={() => setLocation("/")} data-testid="button-back-home">
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to Home
            </Button>
          </div>
        </div>
      </nav>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <article className="prose prose-slate dark:prose-invert max-w-none">
          <h1 className="text-4xl md:text-5xl font-bold mb-4">Privacy Policy</h1>
          <p className="text-muted-foreground text-lg mb-12">Last updated: 23 December 2026</p>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">1. About this policy</h2>
            <p className="text-lg leading-relaxed">This policy explains how Titan Zero handles personal information when you visit our website, use our cleaning-business platform, contact us, or take part in learning and training activities.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">2. Information we may handle</h2>
            <ul className="list-disc pl-6 space-y-2 text-lg">
                          <li>Account and contact details, such as your name, email, business name and information you choose to provide.</li>
                          <li>Business records entered into the platform, which may include leads, customers, staff, bookings, quotes, jobs, invoices, notes, photos and service history.</li>
                          <li>Learning activity and course-related information, such as course progress, assessment responses and competency records entered or generated in the platform.</li>
                          <li>Technical and security information needed to operate the service, such as device, browser, access, diagnostic and event data.</li>
                          <li>Billing and transaction details needed to administer paid services. Payment credentials are handled by the payment provider used in the checkout flow.</li>
                        </ul>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">3. How information is used</h2>
            <ul className="list-disc pl-6 space-y-2 text-lg">
                          <li>Create and administer accounts and provide platform, training and support features.</li>
                          <li>Operate cleaning-business records and workflows that you or your organisation configure.</li>
                          <li>Provide AI-assisted features when enabled. Information supplied to an AI feature may be processed by the AI service configured for that feature, including a provider connected using your own key. Provider terms and privacy practices may also apply.</li>
                          <li>Protect the Service, troubleshoot issues, prevent misuse, maintain records and meet legal obligations.</li>
                          <li>Send service notices and, where permitted, marketing communications. You can opt out of marketing messages.</li>
                        </ul>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">4. Information you enter about other people</h2>
            <p className="text-lg leading-relaxed">If you add customer, worker, supplier or site information, you are responsible for having a lawful basis and giving any notices required for that information to be collected and used in Titan Zero. Configure access carefully and do not enter sensitive information unless the feature is suitable and you are authorised to do so.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">5. Disclosure and service providers</h2>
            <p className="text-lg leading-relaxed">We may disclose information to service providers that help us host, secure, support, bill for or deliver features of Titan Zero, and where disclosure is authorised by you, required by law or needed to protect rights and safety. The providers and processing locations can depend on the feature and configuration in use. Review the provider’s terms when connecting an external service or AI provider.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">6. Storage, security and retention</h2>
            <p className="text-lg leading-relaxed">We use administrative and technical measures intended to protect information from misuse, loss and unauthorised access. No online service can guarantee absolute security. We retain information for as long as reasonably needed for the purpose it was collected, to provide the Service, maintain business and security records, resolve disputes and meet legal obligations. Retention can vary by record type and account settings.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">7. Access, correction and complaints</h2>
            <p className="text-lg leading-relaxed">You can request access to or correction of personal information, or make a privacy complaint, through the <Link href="/contact" className="underline underline-offset-4">Contact page</Link>. Include enough detail for us to identify the issue; we will assess and respond to your request or complaint. We may need to verify your identity and may retain information where the law permits or requires it. If you are not satisfied with how we handle your complaint, you may complain to the Office of the Australian Information Commissioner (OAIC).</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">8. Children and overseas processing</h2>
            <p className="text-lg leading-relaxed">Titan Zero’s business platform is intended for business users and is not designed for children. Depending on the service providers and configuration used, information may be processed or stored outside Australia. Where this occurs, applicable legal requirements continue to apply.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">9. Updates and contact</h2>
            <p className="text-lg leading-relaxed">We may update this policy when our practices or the Service change. The current version and update date will be published on this page. For privacy questions, requests or complaints, use the <Link href="/contact" className="underline underline-offset-4">Contact page</Link>.</p>
          </section>
        </article>
      </main>
    </div>
  );
}
