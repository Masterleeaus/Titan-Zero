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

export default function CookiePolicy() {
  const [, setLocation] = useLocation();
  const { branding, currentLogo } = useBranding();

  return (
    <div className="dark min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
      <SEOHead title="Cookie Policy" description="Information about cookie policy for Titan Zero." ogSiteName="Titan Zero" noIndex noFollow />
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
          <h1 className="text-4xl md:text-5xl font-bold mb-4">Cookie Policy</h1>
          <p className="text-muted-foreground text-lg mb-12">Last updated: 23 December 2026</p>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">What cookies and similar storage do</h2>
            <p className="text-lg leading-relaxed">Cookies and browser storage are small pieces of information kept on your device. Titan Zero may use them to support site and account functions, protect sessions, remember settings, and understand service errors or performance where such measurement is enabled.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">Essential storage</h2>
            <p className="text-lg leading-relaxed">Some storage is needed for core functions such as signing in, maintaining a secure session, remembering essential preferences and protecting the Service. Blocking this storage may prevent account features from working.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">Optional measurement and preferences</h2>
            <p className="text-lg leading-relaxed">Analytics, advertising or other optional storage is used only where enabled for the relevant site or feature and handled according to the controls and notices presented there. Preference storage may remember choices such as theme or language where supported.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">Third-party services</h2>
            <p className="text-lg leading-relaxed">Embedded or connected services may set their own cookies or use similar technologies under their own policies. The services present can vary by page and account configuration. Review the provider’s privacy information when using an external service.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">Your choices</h2>
            <p className="text-lg leading-relaxed">You can review or delete cookies through your browser settings and use any consent controls presented on the site. Disabling or deleting essential storage may require you to sign in again or may make some features unavailable.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold mb-3">Contact</h2>
            <p className="text-lg leading-relaxed">For questions about this policy, use the <Link href="/contact" className="underline underline-offset-4">Contact page</Link>.</p>
          </section>
        </article>
      </main>
    </div>
  );
}
