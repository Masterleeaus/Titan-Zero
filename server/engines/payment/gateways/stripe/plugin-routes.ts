import type {RequestHandler} from 'express';
import {pluginCheckoutSalesOpen} from '../../plugin-checkout.ts';
import {createPluginCheckoutRouter} from '../../plugin-checkout-router.ts';
import {pluginBillingService} from '../../../../services/membership-service';
import {storage} from '../../../../storage';
import {authenticateToken} from '../../../../middleware/auth';
import {getStripeClient,getOrCreateStripeCustomer,isStripeEnabled,getStripeCurrency} from './service';
export function productionPluginCheckoutService(){return pluginBillingService({origin:'https://titanzero.pro',salesOpen:()=>pluginCheckoutSalesOpen(),gateway:async()=>{
 if(!await isStripeEnabled())return null;
 const config=await getStripeCurrency();return config.currency.toUpperCase()==='AUD'?getStripeClient():null;
},customer:async actor=>{const gateway=await getStripeClient(),user=await storage.getUser(actor);if(!gateway||!user)throw Error('Checkout customer unavailable');return getOrCreateStripeCustomer(gateway,actor,user);}});}
export const pluginCheckoutRouter=createPluginCheckoutRouter({service:productionPluginCheckoutService(),authenticate:authenticateToken as RequestHandler});
