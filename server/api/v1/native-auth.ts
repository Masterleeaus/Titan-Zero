/** Internal API v1 requires the original native session, never a legacy parent actor. */
import type { RequestHandler } from 'express';

export function isNativeV1Path(path: string): boolean {
  // The optional team adapter is mounted below /api; also accept the full path.
  return /^(?:\/api)?\/v1(?:\/|$)/i.test(path);
}

export const nativeV1ActorOnly: RequestHandler = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const context = req as typeof req & { isTeamMember?: unknown; teamMember?: unknown; adminTeamMember?: unknown };
  if (context.isTeamMember || context.teamMember || context.adminTeamMember) {
    return res.status(403).json({ error: 'Native company membership required' });
  }
  next();
};
