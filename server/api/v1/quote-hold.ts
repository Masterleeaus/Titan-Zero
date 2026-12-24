/** Temporary fail-closed hold for the unverified internal v1 quote resource only. */
import type { Express, Request, Response } from 'express';
import type { V1Deps } from './kernel.ts';

// These are the five exact path groups introduced by #1420, not desk routes.
export const V1_QUOTE_HOLD_PATHS = Object.freeze([
  '/api/v1/quotes',
  '/api/v1/quotes/:quoteId',
  '/api/v1/quotes/:quoteId/status',
  '/api/v1/quotes/:quoteId/reissue',
  '/api/v1/quotes/:quoteId/job',
]);

export function mountV1QuoteHold(app: Express, deps: Pick<V1Deps, 'authenticate' | 'rateLimit'>): void {
  for (const path of V1_QUOTE_HOLD_PATHS) {
    app.all(path, deps.authenticate, deps.rateLimit, (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).json({ error: 'Internal API quote actions are temporarily unavailable. Use the existing desk quote screens.', code: 'QUOTES_UNAVAILABLE' });
    });
  }
}
