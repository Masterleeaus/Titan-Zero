import { normalizePlatformAppName, PLATFORM_UI_NAME } from "../../../shared/brand.ts";
import type { PublicSeoSettings } from "../hooks/useSeoSettings.ts";

const PUBLIC_HOST = "titanzero.pro";
const PUBLIC_ORIGIN = "https://titanzero.pro";
const DESCRIPTION = "Run a cleaning business from one connected workspace for enquiries, quotes, bookings, jobs, invoices and payments.";
const KEYWORDS = ["cleaning business software", "cleaning business management", "cleaning scheduling", "cleaning quotes and jobs"];

export function isFirstPartyMarketing(hostname: string): boolean {
  return hostname.toLowerCase() === PUBLIC_HOST;
}

/** First-party public marketing is product identity; other deployments retain configured branding.
 * Defaults never fabricate a trial, price, free credits or product offer. */
export function resolveLandingSeo(input: {
  hostname: string;
  origin: string;
  appName?: unknown;
  settings?: PublicSeoSettings | null;
}) {
  if (isFirstPartyMarketing(input.hostname)) {
    return {
      title: `${PLATFORM_UI_NAME} | Cleaning Business Operating System`,
      description: DESCRIPTION,
      canonicalUrl: PUBLIC_ORIGIN,
      ogSiteName: PLATFORM_UI_NAME,
      keywords: KEYWORDS,
    };
  }
  const name = normalizePlatformAppName(input.appName);
  const settings = input.settings;
  return {
    title: settings?.defaultTitle?.trim() || `${name} | Cleaning Business Operating System`,
    description: settings?.defaultDescription?.trim() || DESCRIPTION,
    canonicalUrl: settings?.canonicalBaseUrl?.trim() || input.origin,
    ogSiteName: name,
    keywords: settings?.defaultKeywords?.length ? settings.defaultKeywords : KEYWORDS,
    ogImage: settings?.defaultOgImage || undefined,
    twitterSite: settings?.twitterHandle || undefined,
    twitterCreator: settings?.twitterHandle || undefined,
    googleVerification: settings?.googleVerification || undefined,
    bingVerification: settings?.bingVerification || undefined,
    facebookAppId: settings?.facebookAppId || undefined,
    structuredDataOrg: settings?.structuredDataOrg,
    structuredDataFaq: settings?.structuredDataFaq,
    structuredDataProduct: settings?.structuredDataProduct,
  };
}
