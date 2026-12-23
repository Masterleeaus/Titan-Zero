import { ArrowRight, Check } from "lucide-react";
import { Link } from "wouter";
import { Navbar } from "@/components/landing/Navbar";
import { Footer } from "@/components/landing/Footer";
import { SEOHead } from "@/components/landing/SEOHead";
import { useBranding } from "@/components/BrandingProvider";
import { useSeoSettings } from "@/hooks/useSeoSettings";

type Card = { title: string; description: string; points?: string[]; image?: string; imageAlt?: string };
type Section = { title: string; description: string; cards?: Card[]; points?: string[] };
type Props = { path: string; title: string; description: string; eyebrow: string; intro: string; sections: Section[]; actionLabel?: string; actionHref?: string };

export function ProductPage({ path, title, description, eyebrow, intro, sections, actionLabel = "Get started", actionHref = "/login" }: Props) {
  const { branding } = useBranding();
  const { data: seoSettings } = useSeoSettings();
  return <div className="min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
    <SEOHead title={seoSettings?.defaultTitle || title + " | Titan Zero"} description={seoSettings?.defaultDescription || description} canonicalUrl={"https://titanzero.pro" + path} ogImage={seoSettings?.defaultOgImage || undefined} ogSiteName={branding.app_name || "Titan Zero"} keywords={seoSettings?.defaultKeywords?.length ? seoSettings.defaultKeywords : ["cleaning business software", "Titan Zero"]} />
    <Navbar />
    <main>
      <section className="border-b border-[#232A33] px-5 pb-16 pt-32 sm:px-8 sm:pt-40 lg:pb-20">
        <div className="mx-auto max-w-7xl">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">{eyebrow}</p>
          <h1 className="mt-4 max-w-4xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">{title}</h1>
          <p className="mt-5 max-w-3xl text-lg leading-8 text-[#AAB4C0]">{description}</p>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-[#8B95A5]">{intro}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href={actionHref} className="inline-flex h-11 items-center rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white">{actionLabel}<ArrowRight className="ml-2 h-4 w-4" /></Link>
            <Link href="/contact" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Talk to Titan Zero</Link>
          </div>
        </div>
      </section>
      {sections.map((section, index) => <section key={section.title} className={index % 2 ? "border-y border-[#232A33] bg-[#101317] px-5 py-16 sm:px-8 lg:py-20" : "px-5 py-16 sm:px-8 lg:py-20"}>
        <div className="mx-auto max-w-7xl">
          <div className="max-w-3xl"><h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{section.title}</h2><p className="mt-4 leading-7 text-[#AAB4C0]">{section.description}</p></div>
          {section.cards && <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{section.cards.map(card => <article key={card.title} className="overflow-hidden rounded-xl border border-[#232A33] bg-[#12161B]">
            {card.image && <img src={card.image} alt={card.imageAlt || ""} loading="lazy" className="h-48 w-full object-cover" />}
            <div className="p-5"><h3 className="text-base font-semibold">{card.title}</h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{card.description}</p>
              {card.points && <ul className="mt-4 space-y-2 border-t border-[#232A33] pt-4">{card.points.map(point => <li key={point} className="flex gap-2 text-xs leading-5 text-[#AAB4C0]"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />{point}</li>)}</ul>}
            </div>
          </article>)}</div>}
          {section.points && <ul className="mt-7 grid gap-3 sm:grid-cols-2">{section.points.map(point => <li key={point} className="flex gap-3 rounded-lg border border-[#232A33] bg-[#12161B] p-4 text-sm leading-6 text-[#C1CAD4]"><Check className="mt-1 h-4 w-4 shrink-0 text-emerald-400" />{point}</li>)}</ul>}
        </div>
      </section>)}
    </main>
    <Footer />
  </div>;
}
