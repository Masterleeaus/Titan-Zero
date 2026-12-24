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

export default function TermsOfService() {
  const [, setLocation] = useLocation();
  const { branding, currentLogo } = useBranding();

  return (
    <div className="dark min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
      <SEOHead title="Terms of Service" description="Information about terms of service for Titan Zero." ogSiteName="Titan Zero" noIndex noFollow />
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
          <h1 className="text-4xl md:text-5xl font-bold mb-4">Terms of Service</h1>
          <p className="text-muted-foreground text-lg mb-12">Last updated: 23 December 2026</p>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">1. Using Titan Zero</h2>
            <p className="text-lg leading-relaxed">These terms apply when you visit or use Titan Zero’s website, training resources and cleaning-business software (the “Service”). By using the Service, you agree to these terms. If you use it for a business or organisation, you confirm that you are authorised to accept these terms for that organisation.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">2. Accounts and security</h2>
            <ul className="list-disc pl-6 space-y-2 text-lg">
                          <li>Provide accurate account and business information and keep it current.</li>
                          <li>Keep credentials and access links secure. You are responsible for activity performed through your account and for promptly telling us about suspected unauthorised access.</li>
                          <li>Use the Service only if you are legally able to enter into these terms.</li>
                        </ul>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">3. The Service and training</h2>
            <p className="text-lg leading-relaxed">Titan Zero provides learning material, business setup and expansion resources, cleaning-business workflows, customer and job management tools, and AI-assisted features. Features and course material may change as the platform develops. Course completion records describe activity within the platform; they do not by themselves create a licence, accredited qualification, regulatory approval or proof of workplace competency.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">4. AI-assisted information</h2>
            <p className="text-lg leading-relaxed">AI outputs and generated material are assistance for planning and administration. They can be incomplete or incorrect and must be checked by a suitably qualified person before use. You remain responsible for service scope, quotations, customer communications, staff instructions, safety decisions, compliance and work performed. Do not use an AI output as a substitute for manufacturer instructions, site rules, professional advice or emergency services.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">5. Your responsibilities and acceptable use</h2>
            <ul className="list-disc pl-6 space-y-2 text-lg">
                          <li>Use the Service lawfully and respect the rights and privacy of customers, workers and other people.</li>
                          <li>Obtain any permissions and notices required before adding personal, site, image, training or customer information.</li>
                          <li>Do not misuse the Service, interfere with its security or operation, upload malicious material, or attempt unauthorised access.</li>
                          <li>Check that staff are trained, competent and appropriately supervised for the work assigned, including specialist and higher-risk services.</li>
                        </ul>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">6. Your content</h2>
            <p className="text-lg leading-relaxed">You retain rights in the information and content you submit. You give Titan Zero permission to host, process and display that content as reasonably needed to provide and maintain the Service, support your instructions, protect the platform and meet legal obligations. You are responsible for having the rights and permissions needed to submit it.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">7. Plans, fees and cancellation</h2>
            <p className="text-lg leading-relaxed">Any applicable plan, price, billing interval, usage budget, included feature and cancellation terms are shown in the relevant product or checkout flow and form part of your purchase. Taxes and third-party charges will be identified where applicable. You may cancel through the available account controls or support channel; cancellation takes effect as stated at the time of cancellation. Nothing in these terms removes rights or remedies that cannot be excluded under Australian law.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">8. Availability and changes</h2>
            <p className="text-lg leading-relaxed">We may maintain, update or change the Service, and some features may depend on third-party services or your configuration. We will take reasonable steps to communicate material changes that affect paid services. We do not promise uninterrupted availability.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">9. Intellectual property</h2>
            <p className="text-lg leading-relaxed">Titan Zero and its licensors retain rights in the Service, platform software, branding and materials we provide, except for your content and third-party material. We give you a limited, non-exclusive, non-transferable right to use the Service for its intended business and learning purposes while your access is active.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">10. Suspension and termination</h2>
            <p className="text-lg leading-relaxed">We may restrict or suspend access where reasonably necessary to protect people, the Service or other users, address a serious breach, or comply with law. Where practical, we will give notice and an opportunity to resolve the issue. You can stop using the Service and cancel a paid plan under its stated cancellation terms.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">11. Liability and Australian Consumer Law</h2>
            <p className="text-lg leading-relaxed">Nothing in these terms excludes, restricts or modifies a consumer guarantee, right or remedy that cannot lawfully be excluded. To the extent permitted by law, each party’s liability is limited to loss that is reasonably foreseeable and directly caused by its breach or negligence. This clause does not limit liability that cannot be limited by law.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">12. Contact and mandatory rights</h2>
            <p className="text-lg leading-relaxed">Mandatory consumer protections that apply to you are not excluded by these terms. For questions or complaints, use the <Link href="/contact" className="underline underline-offset-4">Contact page</Link>.</p>
          </section>
        </article>
      </main>
    </div>
  );
}
