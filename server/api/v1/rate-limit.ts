/** Per business and signed-in person, per process (#1407). Answers 429 with Retry-After. */
import type { RequestHandler } from 'express';

export function createV1RateLimit(options: { perMinute: number; now?: () => number; maxKeys?: number }): RequestHandler {
  const { perMinute, now = Date.now, maxKeys = 50000 } = options;
  if (!Number.isSafeInteger(perMinute) || perMinute < 1) throw Error('Invalid v1 rate limit');
  const windows = new Map<string, { start: number; count: number }>();
  return (req, res, next) => {
    const user = (req as typeof req & { user?: { id?: unknown; companyId?: unknown } }).user;
    const key = `${typeof user?.companyId === 'string' ? user.companyId : '-'}:${typeof user?.id === 'string' ? user.id : req.ip}`;
    const at = now();
    let entry = windows.get(key);
    if (!entry || at - entry.start >= 60000) {
      if (!entry && windows.size >= maxKeys) for (const [k, v] of windows) if (at - v.start >= 60000) windows.delete(k);
      entry = { start: at, count: 0 };
      windows.set(key, entry);
    }
    entry.count++;
    if (entry.count > perMinute) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.start + 60000 - at) / 1000))));
      res.status(429).json({ error: 'Too many requests. Wait a moment and try again.', code: 'RATE_LIMITED' });
      return;
    }
    next();
  };
}
