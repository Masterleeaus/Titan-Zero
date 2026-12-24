import { ArrowRight, Check } from "lucide-react";
import { Link } from "wouter";
import { Navbar } from "@/components/landing/Navbar";
import { Footer } from "@/components/landing/Footer";
import { SEOHead } from "@/components/landing/SEOHead";
import { isUnapprovedPluginMarketingPath } from "@shared/public-plugin-pages";
import { resolveMarketingAppLink } from "@/lib/landing-seo";

type Card = { title: string; description: string; points?: string[]; image?: string; imageAlt?: string; href?: string; external?: boolean; linkLabel?: string };
type Section = { title: string; description: string; cards?: Card[]; points?: string[] };
type ReferenceLink = { href: string; label: string };
type Props = { path: string; title: string; description: string; eyebrow: string; intro: string; sections: Section[]; actionLabel?: string; actionHref?: string; referenceLink?: ReferenceLink };

export function ProductPage({ path, title, description, eyebrow, intro, sections, actionLabel = "Get started", actionHref = "/login", referenceLink }: Props) {
  const unapprovedPluginPage = isUnapprovedPluginMarketingPath(path);
  const appAction = actionHref === "/login" ? resolveMarketingAppLink(window.location.hostname, "/login") : actionHref;
  return <div className="min-h-screen bg-[#0B0D10] text-[#F0F3F6]">
    <SEOHead title={title + " | Titan Zero"} description={description} canonicalUrl={unapprovedPluginPage ? undefined : "https://titanzero.io" + path} ogImage="https://titanzero.io/images/titan-zero-commercial.webp" ogSiteName="Titan Zero" noIndex={unapprovedPluginPage} noFollow={unapprovedPluginPage} keywords={["cleaning business software", "cleaning business management", "Titan Zero"]} />
    <Navbar />
    <main>
      <section className="border-b border-[#232A33] px-5 pb-16 pt-32 sm:px-8 sm:pt-40 lg:pb-20">
        <div className="mx-auto max-w-7xl">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B95A5]">{eyebrow}</p>
          <h1 className="mt-4 max-w-4xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">{title}</h1>
          <p className="mt-5 max-w-3xl text-lg leading-8 text-[#AAB4C0]">{description}</p>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-[#8B95A5]">{intro}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            {appAction.startsWith("https://") ? <a href={appAction} className="inline-flex h-11 items-center rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white">{actionLabel}<ArrowRight className="ml-2 h-4 w-4" /></a> : <Link href={appAction} className="inline-flex h-11 items-center rounded-lg bg-[#F0F3F6] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white">{actionLabel}<ArrowRight className="ml-2 h-4 w-4" /></Link>}
            <Link href="/contact" className="inline-flex h-11 items-center rounded-lg border border-[#38424F] px-4 text-sm font-semibold hover:bg-[#171C22]">Talk to Titan Zero</Link>
            {referenceLink && <a href={referenceLink.href} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center rounded-lg px-2 text-sm font-semibold text-[#C1CAD4] hover:text-white">{referenceLink.label}<ArrowRight className="ml-2 h-4 w-4" /></a>}
          </div>
        </div>
      </section>
      {sections.map((section, index) => <section key={section.title} className={index % 2 ? "border-y border-[#232A33] bg-[#101317] px-5 py-16 sm:px-8 lg:py-20" : "px-5 py-16 sm:px-8 lg:py-20"}>
        <div className="mx-auto max-w-7xl">
          <div className="max-w-3xl"><h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{section.title}</h2><p className="mt-4 leading-7 text-[#AAB4C0]">{section.description}</p></div>
          {section.cards && <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{section.cards.map(card => {
            const content = <>
              {card.image && <img src={card.image} alt={card.imageAlt || ""} width="1200" height="675" loading="lazy" decoding="async" className="aspect-[16/9] h-48 w-full object-cover" />}
              <div className="p-5"><h3 className="text-base font-semibold">{card.title}</h3><p className="mt-2 text-sm leading-6 text-[#AAB4C0]">{card.description}</p>
                {card.points && <ul className="mt-4 space-y-2 border-t border-[#232A33] pt-4">{card.points.map(point => <li key={point} className="flex gap-2 text-xs leading-5 text-[#AAB4C0]"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />{point}</li>)}</ul>}
                {card.href && <span className="mt-4 inline-flex items-center text-xs font-semibold text-[#F0F3F6]">{card.linkLabel || "Open page"}<ArrowRight className="ml-2 h-3.5 w-3.5" /></span>}
              </div>
            </>;
            const cardClass = "block overflow-hidden rounded-xl border border-[#232A33] bg-[#12161B] transition-colors hover:border-[#38424F]";
            if (card.href && card.external) return <a key={card.title} href={card.href} target="_blank" rel="noreferrer" className={cardClass}>{content}</a>;
            if (card.href) return <Link key={card.title} href={card.href} className={cardClass}>{content}</Link>;
            return <article key={card.title} className="overflow-hidden rounded-xl border border-[#232A33] bg-[#12161B]">{content}</article>;
          })}</div>}
          {section.points && <ul className="mt-7 grid gap-3 sm:grid-cols-2">{section.points.map(point => <li key={point} className="flex gap-3 rounded-lg border border-[#232A33] bg-[#12161B] p-4 text-sm leading-6 text-[#C1CAD4]"><Check className="mt-1 h-4 w-4 shrink-0 text-emerald-400" />{point}</li>)}</ul>}
        </div>
      </section>)}
    </main>
    <Footer />
  </div>;
}
