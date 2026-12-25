/** Per business and signed-in person, per process (#1407). Answers 429 with Retry-After. */
import type { RequestHandler } from 'express';

export function createV1RateLimit(options: { perMinute: number; now?: () => number; maxKeys?: number }): RequestHandler {
  const { perMinute, now = Date.now, maxKeys = 50000 } = options;
  if (!Number.isSafeInteger(perMinute) || perMinute < 1) throw Error('Invalid v1 rate limit');
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw Error('Invalid v1 rate limit key cap');
  const windows = new Map<string, { start: number; count: number }>();
  // When saturated, cache the earliest active expiry instead of scanning the
  // full map on every rejected new key. Existing windows are never evicted early.
  let nextCapacityCheckAt = -Infinity;
  return (req, res, next) => {
    const user = (req as typeof req & { user?: { id?: unknown; companyId?: unknown } }).user;
    const key = `${typeof user?.companyId === 'string' ? user.companyId : '-'}:${typeof user?.id === 'string' ? user.id : req.ip}`;
    const at = now();
    const refuse = (retryAt: number) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((retryAt - at) / 1000))));
      res.status(429).json({ error: 'Too many requests. Wait a moment and try again.', code: 'RATE_LIMITED' });
    };
    let entry = windows.get(key);
    if (!entry && windows.size >= maxKeys) {
      if (at >= nextCapacityCheckAt) {
        nextCapacityCheckAt = Infinity;
        for (const [k, v] of windows) {
          const expiry = v.start + 60000;
          if (at >= expiry) windows.delete(k);
          else nextCapacityCheckAt = Math.min(nextCapacityCheckAt, expiry);
        }
      }
      // Never allocate a new key beyond the configured hard cap. Known keys
      // retain their current counters, and an expired slot becomes reusable.
      if (windows.size >= maxKeys) {
        refuse(nextCapacityCheckAt);
        return;
      }
    }
    if (!entry || at - entry.start >= 60000) {
      entry = { start: at, count: 0 };
      windows.set(key, entry);
      nextCapacityCheckAt = Math.min(nextCapacityCheckAt, entry.start + 60000);
    }
    entry.count++;
    if (entry.count > perMinute) {
      refuse(entry.start + 60000);
      return;
    }
    next();
  };
}
