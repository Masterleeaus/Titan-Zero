/**
 * Installable app shell (#788). Registers /sw.js in production over https, and empties the shell caches on sign-out
 * and company switch so nothing from one business stays on a shared device for the next session. The worker itself
 * never caches business data; purging also covers the shared build assets so a new session starts clean.
 */
export const SERVICE_WORKER_URL = '/sw.js';
export const PWA_CACHE_PREFIX = 'tz-shell-';

type PwaEnvironment = {
  navigator?: { serviceWorker?: { register(url: string, options?: { scope?: string }): Promise<unknown>; controller?: { postMessage(message: unknown): void } | null } };
  location?: { protocol: string; hostname: string; pathname?: string };
  caches?: { keys(): Promise<string[]>; delete(name: string): Promise<boolean> };
};

const env = (): PwaEnvironment => (typeof window === 'undefined' ? {} : (window as unknown as PwaEnvironment));

/** True when this page may register the worker: production build, https (or localhost for checks), worker support. */
export function canRegisterServiceWorker(production: boolean, w: PwaEnvironment = env()): boolean {
  if (!production || !w.navigator?.serviceWorker || !w.location) return false;
  // Private invoice links forbid workers by policy and are never part of the installed app.
  if (/^\/invoice-view(\/|$)/.test(w.location.pathname ?? '')) return false;
  return w.location.protocol === 'https:' || w.location.hostname === 'localhost' || w.location.hostname === '127.0.0.1';
}

export async function registerServiceWorker(production: boolean, w: PwaEnvironment = env()): Promise<boolean> {
  if (!canRegisterServiceWorker(production, w)) return false;
  try {
    await w.navigator!.serviceWorker!.register(SERVICE_WORKER_URL, { scope: '/' });
    return true;
  } catch {
    // An unregistered worker only means no install or offline page; the app works the same.
    return false;
  }
}

/** Empties this app's caches. Safe to call anywhere; never throws and never touches other caches. */
export async function purgePwaCaches(w: PwaEnvironment = env()): Promise<void> {
  try {
    w.navigator?.serviceWorker?.controller?.postMessage({ type: 'purge' });
  } catch { /* the page-side purge below still runs */ }
  try {
    const names = (await w.caches?.keys()) ?? [];
    await Promise.all(names.filter((name) => name.startsWith(PWA_CACHE_PREFIX)).map((name) => w.caches!.delete(name)));
  } catch { /* storage may be unavailable in private browsing */ }
}
