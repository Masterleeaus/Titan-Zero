import {Router,type RequestHandler} from 'express';
import type {AuthRequest} from '../../middleware/auth';
import {getCompanyScope,CompanyScopeError} from '../../middleware/company-scope.ts';
import {apiRateLimiter} from '../../middleware/rateLimiter.ts';
import {createPluginCheckoutService,parsePluginCheckout,PluginCheckoutError} from './plugin-checkout.ts';
export function createPluginCheckoutRouter(deps:{service:ReturnType<typeof createPluginCheckoutService>;authenticate:RequestHandler}){
 const router=Router();const handler=(write:boolean,action?:'downgrade'|'cancel'|'expire'):RequestHandler=>async(req:AuthRequest,res)=>{
  res.setHeader('Cache-Control','no-store');const actor=req.userId;if(typeof actor!=='string'||req.user?.id!==actor){res.status(401).json({error:'authentication_required'});return;}
  try{const company=getCompanyScope(req);if(Object.keys(req.query).length){res.status(400).json({error:'invalid_request'});return;}
   if(!write){res.json(await deps.service.list(company,actor));return;}
   const input=parsePluginCheckout(req.body);if(!input){res.status(400).json({error:'invalid_request'});return;}res.json(action==='expire'?await deps.service.expire(company,actor,input):action?await deps.service.change(company,actor,input,action):await deps.service.create(company,actor,input));
  }catch(e){res.status(e instanceof PluginCheckoutError?e.status:e instanceof CompanyScopeError?403:503).json({error:e instanceof PluginCheckoutError?e.code:'plugin_checkout_unavailable'});}
 };
 router.get('/plugin-plans',deps.authenticate,apiRateLimiter,handler(false));router.post('/plugin-checkout',deps.authenticate,apiRateLimiter,handler(true));router.post('/plugin-downgrade',deps.authenticate,apiRateLimiter,handler(true,'downgrade'));router.post('/plugin-cancel',deps.authenticate,apiRateLimiter,handler(true,'cancel'));router.post('/plugin-expire',deps.authenticate,apiRateLimiter,handler(true,'expire'));return router;
}
