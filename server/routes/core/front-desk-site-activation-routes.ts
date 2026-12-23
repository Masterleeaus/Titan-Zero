import type { Express, RequestHandler } from 'express';
import { createSiteActivationStatusService, TZFD_SITE_ACTIVATION_PATH } from '../../infrastructure/front-desk/site-activation-status.ts';
/** Disabled by default until native and plugin contract verification. No scheduled egress. */
export function registerSiteActivationStatusRoute(app: Express, deps:{enabled:boolean;rateLimiter:RequestHandler;service:ReturnType<typeof createSiteActivationStatusService>}) {
  if (deps.enabled !== true) return;
  app.get(TZFD_SITE_ACTIVATION_PATH, deps.rateLimiter, async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    // GET is signed over the exact empty body. Refuse query identity and request bodies.
    if (Object.keys(req.query).length || (req.headers['content-length'] && req.headers['content-length']!=='0') || req.headers['transfer-encoding']) {
      res.status(400).json({error:'bad_request'});return;
    }
    const result=await deps.service(req.headers as Record<string,unknown>);
    for(const [key,value] of Object.entries(result.headers))res.setHeader(key,value);
    res.status(result.status).send(result.body);
  });
}
