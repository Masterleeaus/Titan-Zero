/** Bearer-link pages never use the ordinary app HTML, inline branding, fonts or third-party scripts. */
export const PRIVATE_INVOICE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'";

const assetJs = /^\/assets\/[A-Za-z0-9._-]+\.js$/;
const assetCss = /^\/assets\/[A-Za-z0-9._-]+\.css$/;
function attr(tag: string, key: string): string | undefined {
  return new RegExp(`\\s${key}\\s*=\\s*(["'])([^"']*)\\1`, 'i').exec(tag)?.[2];
}

/** Reconstruct a minimal document from the trusted build's local, validated asset references only. */
export function privateInvoiceDocument(buildHtml: string): string {
  const scripts = [...buildHtml.matchAll(/<script\b[^>]*>/gi)]
    .map(match => match[0])
    .filter(tag => attr(tag, 'type') === 'module' && assetJs.test(attr(tag, 'src') ?? ''))
    .map(tag => attr(tag, 'src')!);
  const links = [...buildHtml.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]);
  const styles = links.filter(tag => attr(tag, 'rel') === 'stylesheet' && assetCss.test(attr(tag, 'href') ?? '')).map(tag => attr(tag, 'href')!);
  const preloads = links.filter(tag => attr(tag, 'rel') === 'modulepreload' && assetJs.test(attr(tag, 'href') ?? '')).map(tag => attr(tag, 'href')!);
  // An unexpected output shape must fail closed rather than serve the shared HTML.
  if (scripts.length !== 1 || styles.length < 1 || styles.length > 16 || preloads.length > 64) {
    throw new Error('Private invoice build assets unavailable');
  }
  const css = [...new Set(styles)].map(href => `<link rel="stylesheet" href="${href}">`).join('');
  const preload = [...new Set(preloads)].map(href => `<link rel="modulepreload" href="${href}">`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Customer invoice | Titan Zero</title>${css}${preload}</head><body><div id="root"></div><script type="module" crossorigin src="${scripts[0]}"></script></body></html>`;
}
