import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrandingProvider, useBranding } from "../../../client/src/components/BrandingProvider";
import { ThemeProvider } from "../../../client/src/components/ThemeProvider";
import { SEOHead } from "../../../client/src/components/landing/SEOHead";
import { resolveLandingSeo } from "../../../client/src/lib/landing-seo";
import type { PublicSeoSettings } from "../../../client/src/hooks/useSeoSettings";

const settings = { defaultTitle: "Custom title", defaultDescription: "Custom description", canonicalBaseUrl: "https://owner.example", defaultKeywords: ["custom"] } as PublicSeoSettings;
const qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => {
  await new Promise(r => setTimeout(r, 50));
  return { app_name: "Example Business", app_tagline: "Tenant tagline" };
} } } });
let setHost: (value: string) => void;
function Fixture() {
  const [host, updateHost] = useState("titanzero.pro");
  setHost = updateHost;
  const { branding } = useBranding();
  return <>{host === "app" ? <span data-testid="tenant-name">{branding.app_name}</span> : <SEOHead {...resolveLandingSeo({ hostname: host, origin: "https://" + host, appName: branding.app_name, settings })} />}</>;
}
async function wait() { await new Promise(r => setTimeout(r, 500)); }
function equal(actual: unknown, expected: unknown) { if (actual !== expected) throw new Error(`${actual} !== ${expected}`); }
function meta(name: string) { return document.querySelector(`meta[property="${name}"]`)?.getAttribute("content"); }
function softwareSchema() { return Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(s => JSON.parse(s.textContent || "{}")).find(s => s["@type"] === "SoftwareApplication"); }
async function run() {
  createRoot(document.getElementById("landing-seo-test")!).render(<QueryClientProvider client={qc}><ThemeProvider><BrandingProvider><Fixture /></BrandingProvider></ThemeProvider></QueryClientProvider>);
  await wait();
  equal(document.title, "Titan Zero | Cleaning Business Operating System");
  equal(meta("og:site_name"), "Titan Zero");
  equal(document.querySelector('link[rel="canonical"]')?.getAttribute("href"), "https://titanzero.pro");
  equal(softwareSchema()?.offers, undefined);
  setHost("owner.example"); await wait();
  equal(document.title, "Custom title | Example Business");
  equal(meta("og:site_name"), "Example Business");
  equal(document.querySelector('link[rel="canonical"]')?.getAttribute("href"), "https://owner.example");
  equal(softwareSchema()?.offers, undefined);
  setHost("app"); await wait();
  equal(document.title, "Example Business - Tenant tagline");
  equal(document.querySelector('[data-testid="tenant-name"]')?.textContent, "Example Business");
}
run().then(() => console.log("LANDING_SEO_BROWSER_PASS")).catch(e => console.error("LANDING_SEO_BROWSER_FAIL:" + e.message));
