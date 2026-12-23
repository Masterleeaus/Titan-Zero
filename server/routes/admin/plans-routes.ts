'use strict';
import { Router, Response } from 'express';
import { storage } from '../../storage';
import { AdminRequest, requireAdminPermission } from '../../middleware/admin-auth';
import { insertPlanSchema } from '@shared/schema';
import { db } from '../../db';
import { eq } from 'drizzle-orm';
import Stripe from 'stripe';
import { 
  resetRazorpayClient, 
  getActivePaymentGateway, 
  createRazorpayPlan,
  fetchRazorpayPlan,
  isRazorpayConfigured,
  isRazorpayEnabled,
} from '../../services/razorpay-service';
import {
  resetStripeClient,
  getStripeClient as getSharedStripeClient,
  getStripeCurrency,
  isStripeEnabled,
} from '../../services/stripe-service';
import {
  isPayPalConfigured,
  isPayPalEnabled,
  createPayPalProduct,
  createPayPalPlan,
  fetchPayPalPlan,
  deactivatePayPalPlan,
  getPayPalCurrency,
} from '../../services/paypal-service';
import {
  isPaystackConfigured,
  isPaystackEnabled,
  createPaystackPlan,
  getPaystackCurrency,
} from '../../services/paystack-service';
import {
  isMercadoPagoConfigured,
  isMercadoPagoEnabled,
  createMercadoPagoSubscriptionPlan,
  getMercadoPagoCurrency,
} from '../../services/mercadopago-service';
import { logger } from '../../utils/logger';
import { registerPlanSyncRoutes } from './plans-sync-routes';
import { resolveCommercialChange, type CommercialPlanShape } from '../../engines/payment/commercial-catalogue';

// The shared Stripe client from the Stripe settings (same key lookup as before, one client for the app).
async function getStripeClient(): Promise<Stripe | null> {
  try {
    return await getSharedStripeClient();
  } catch (error) {
    logger.error('Error initializing Stripe client:', error);
    return null;
  }
}

async function getDefaultCurrency(): Promise<string> {
  try {
    const currencyConfig = await getStripeCurrency();
    return currencyConfig.currency;
  } catch (error) {
    logger.error('Error getting default currency:', error);
    return 'USD';
  }
}

/** The configured Stripe currency, or null when it can't be read (no USD fallback: #707 plans must be AUD). */
async function strictStripeCurrency(): Promise<string | null> {
  try {
    return (await getStripeCurrency()).currency;
  } catch {
    return null;
  }
}

/** The fields the Titan Zero catalogue checks (#707), from a plan as it will be saved. */
function commercialShape(plan: Record<string, unknown>): CommercialPlanShape {
  return {
    name: plan.name,
    monthlyPrice: plan.monthlyPrice,
    yearlyPrice: plan.yearlyPrice,
    // The column defaults to active when a new plan doesn't say.
    isActive: plan.isActive ?? true,
    otherGatewayPrices: [
      plan.razorpayMonthlyPrice, plan.razorpayYearlyPrice, plan.paypalMonthlyPrice, plan.paypalYearlyPrice,
      plan.paystackMonthlyPrice, plan.paystackYearlyPrice, plan.mercadopagoMonthlyPrice, plan.mercadopagoYearlyPrice,
    ],
  };
}

function convertPriceFields(bodyData: any): any {
  const result = { ...bodyData };
  const priceFields = [
    'monthlyPrice', 'yearlyPrice', 'razorpayMonthlyPrice', 'razorpayYearlyPrice',
    'paypalMonthlyPrice', 'paypalYearlyPrice', 'paystackMonthlyPrice', 'paystackYearlyPrice',
    'mercadopagoMonthlyPrice', 'mercadopagoYearlyPrice'
  ];
  
  for (const field of priceFields) {
    if (typeof result[field] === 'number') {
      result[field] = result[field].toFixed(2);
    }
  }
  
  return result;
}

export function registerPlansRoutes(router: Router) {
  router.get('/plans', requireAdminPermission('billing', 'plans', 'read'), async (req: AdminRequest, res: Response) => {
    try {
      const plans = await storage.getAllPlans();
      res.json(plans);
    } catch (error) {
      logger.error('Error fetching plans:', error);
      res.status(500).json({ error: 'Failed to fetch plans' });
    }
  });

  router.post('/plans', requireAdminPermission('billing', 'plans', 'create'), async (req: AdminRequest, res: Response) => {
    try {
      const bodyData = convertPriceFields(req.body);
      
      let planData;
      try {
        planData = insertPlanSchema.parse(bodyData);
      } catch (validationError: any) {
        if (validationError.issues) {
          return res.status(400).json({ 
            error: 'Validation failed', 
            details: validationError.issues 
          });
        }
        throw validationError;
      }
      
      // A Titan Zero paid plan must match the approved catalogue before anything is saved or sent to a gateway (#707).
      const commercialChange = resolveCommercialChange({
        body: req.body,
        saved: commercialShape(planData),
        stripeCurrency: await strictStripeCurrency(),
      });
      if (commercialChange.ok === false) {
        return res.status(400).json({ error: commercialChange.error });
      }
      if (commercialChange.features !== undefined) {
        planData.features = commercialChange.features;
      }

      let newPlan = await storage.createPlan(planData);
      
      const gatewaySync: Record<string, { status: 'success' | 'failed' | 'skipped'; error?: string }> = {};

      gatewaySync.razorpay = { status: 'skipped' };
      const razorpayConfigured = (await isRazorpayEnabled()) && (await isRazorpayConfigured());
      if (razorpayConfigured) {
        try {
          const monthlyInrAmount = planData.razorpayMonthlyPrice ? parseFloat(planData.razorpayMonthlyPrice.toString()) : 0;
          let razorpayMonthlyPlanId: string | null = null;
          
          if (monthlyInrAmount > 0) {
            const monthlyPlan = await createRazorpayPlan({
              period: 'monthly',
              interval: 1,
              name: `${planData.displayName} - Monthly`,
              amount: monthlyInrAmount,
              currency: 'INR',
              description: planData.description || undefined,
              notes: { planId: newPlan.id, billingPeriod: 'monthly' }
            });
            razorpayMonthlyPlanId = monthlyPlan.id;
            logger.info(`✅ [Razorpay] Created monthly plan ${monthlyPlan.id} with INR ${monthlyInrAmount}`);
          }
          
          let razorpayYearlyPlanId: string | null = null;
          const yearlyInrAmount = planData.razorpayYearlyPrice ? parseFloat(planData.razorpayYearlyPrice.toString()) : 0;
          if (yearlyInrAmount > 0) {
            const yearlyPlan = await createRazorpayPlan({
              period: 'yearly',
              interval: 1,
              name: `${planData.displayName} - Yearly`,
              amount: yearlyInrAmount,
              currency: 'INR',
              description: planData.description || undefined,
              notes: { planId: newPlan.id, billingPeriod: 'yearly' }
            });
            razorpayYearlyPlanId = yearlyPlan.id;
            logger.info(`✅ [Razorpay] Created yearly plan ${yearlyPlan.id} with INR ${yearlyInrAmount}`);
          }
          
          if (razorpayMonthlyPlanId || razorpayYearlyPlanId) {
            await storage.updatePlan(newPlan.id, { razorpayPlanId: razorpayMonthlyPlanId, razorpayYearlyPlanId });
            const updatedPlan = await storage.getPlan(newPlan.id);
            if (updatedPlan) newPlan = updatedPlan;
          }
          gatewaySync.razorpay = { status: 'success' };
        } catch (razorpayError: any) {
          logger.error('❌ [Razorpay] Error syncing plan to Razorpay:', razorpayError.message);
          gatewaySync.razorpay = { status: 'failed', error: razorpayError.message };
        }
      }
      
      gatewaySync.stripe = { status: 'skipped' };
      const stripeEnabled = await isStripeEnabled();
      const stripe = stripeEnabled ? await getStripeClient() : null;
      if (stripe) {
        try {
          const currency = await getDefaultCurrency();
          
          const stripeProduct = await stripe.products.create({
            name: planData.displayName,
            description: planData.description || undefined,
            metadata: { planId: newPlan.id, planName: planData.name }
          });
          
          const monthlyAmount = parseFloat(planData.monthlyPrice.toString());
          let monthlyPrice: Stripe.Price | null = null;
          if (monthlyAmount > 0) {
            monthlyPrice = await stripe.prices.create({
              product: stripeProduct.id,
              unit_amount: Math.round(monthlyAmount * 100),
              currency: currency.toLowerCase(),
              recurring: { interval: 'month' },
              metadata: { planId: newPlan.id, billingPeriod: 'monthly' }
            });
          }
          
          let yearlyPrice: Stripe.Price | null = null;
          if (planData.yearlyPrice) {
            const yearlyAmount = parseFloat(planData.yearlyPrice.toString());
            if (yearlyAmount > 0) {
              yearlyPrice = await stripe.prices.create({
                product: stripeProduct.id,
                unit_amount: Math.round(yearlyAmount * 100),
                currency: currency.toLowerCase(),
                recurring: { interval: 'year' },
                metadata: { planId: newPlan.id, billingPeriod: 'yearly' }
              });
            }
          }
          
          await storage.updatePlan(newPlan.id, {
            stripeProductId: stripeProduct.id,
            stripeMonthlyPriceId: monthlyPrice?.id || null,
            stripeYearlyPriceId: yearlyPrice?.id || null
          });
          
          const updatedPlan = await storage.getPlan(newPlan.id);
          if (updatedPlan) newPlan = updatedPlan;
          
          logger.info(`✅ [Stripe] Created product ${stripeProduct.id} and prices for plan ${newPlan.id}`);
          gatewaySync.stripe = { status: 'success' };
        } catch (stripeError: any) {
          logger.error('❌ [Stripe] Error syncing plan to Stripe:', stripeError.message);
          gatewaySync.stripe = { status: 'failed', error: stripeError.message };
        }
      }
      
      gatewaySync.paypal = { status: 'skipped' };
      const paypalConfigured = (await isPayPalEnabled()) && (await isPayPalConfigured());
      if (paypalConfigured) {
        try {
          const paypalCurrency = await getPayPalCurrency();
          const paypalUpdateData: any = {};
          
          const paypalProduct = await createPayPalProduct({
            name: planData.displayName,
            description: planData.description || undefined,
            type: 'SERVICE',
          });
          paypalUpdateData.paypalProductId = paypalProduct.id;
          
          const paypalMonthlyAmount = planData.paypalMonthlyPrice ? parseFloat(planData.paypalMonthlyPrice.toString()) : 0;
          if (paypalMonthlyAmount > 0) {
            const monthlyPlan = await createPayPalPlan({
              productId: paypalProduct.id,
              name: `${planData.displayName} - Monthly`,
              description: planData.description || undefined,
              billingCycles: [{
                frequency: { interval_unit: 'MONTH', interval_count: 1 },
                tenure_type: 'REGULAR',
                sequence: 1,
                total_cycles: 0,
                pricing_scheme: {
                  fixed_price: { value: paypalMonthlyAmount.toFixed(2), currency_code: paypalCurrency.currency },
                },
              }],
            });
            paypalUpdateData.paypalMonthlyPlanId = monthlyPlan.id;
          }
          
          const paypalYearlyAmount = planData.paypalYearlyPrice ? parseFloat(planData.paypalYearlyPrice.toString()) : 0;
          if (paypalYearlyAmount > 0) {
            const yearlyPlan = await createPayPalPlan({
              productId: paypalProduct.id,
              name: `${planData.displayName} - Yearly`,
              description: planData.description || undefined,
              billingCycles: [{
                frequency: { interval_unit: 'YEAR', interval_count: 1 },
                tenure_type: 'REGULAR',
                sequence: 1,
                total_cycles: 0,
                pricing_scheme: {
                  fixed_price: { value: paypalYearlyAmount.toFixed(2), currency_code: paypalCurrency.currency },
                },
              }],
            });
            paypalUpdateData.paypalYearlyPlanId = yearlyPlan.id;
          }
          
          if (Object.keys(paypalUpdateData).length > 0) {
            await storage.updatePlan(newPlan.id, paypalUpdateData);
            const updatedPlan = await storage.getPlan(newPlan.id);
            if (updatedPlan) newPlan = updatedPlan;
          }
          gatewaySync.paypal = { status: 'success' };
        } catch (paypalError: any) {
          logger.error('❌ [PayPal] Error syncing plan to PayPal:', paypalError.message);
          gatewaySync.paypal = { status: 'failed', error: paypalError.message };
        }
      }
      
      gatewaySync.paystack = { status: 'skipped' };
      const paystackConfigured = (await isPaystackEnabled()) && (await isPaystackConfigured());
      if (paystackConfigured) {
        try {
          const paystackCurrency = await getPaystackCurrency();
          const paystackUpdateData: any = {};
          const PAYSTACK_MIN_AMOUNT = 1;
          
          const paystackMonthlyAmount = planData.paystackMonthlyPrice ? parseFloat(planData.paystackMonthlyPrice.toString()) : 0;
          if (paystackMonthlyAmount >= PAYSTACK_MIN_AMOUNT) {
            const monthlyPlan = await createPaystackPlan({
              name: `${planData.displayName} - Monthly`,
              interval: 'monthly',
              amount: paystackMonthlyAmount,
              currency: paystackCurrency.currency,
              description: planData.description || undefined,
            });
            paystackUpdateData.paystackMonthlyPlanCode = monthlyPlan.plan_code;
          }
          
          const paystackYearlyAmount = planData.paystackYearlyPrice ? parseFloat(planData.paystackYearlyPrice.toString()) : 0;
          if (paystackYearlyAmount >= PAYSTACK_MIN_AMOUNT) {
            const yearlyPlan = await createPaystackPlan({
              name: `${planData.displayName} - Yearly`,
              interval: 'annually',
              amount: paystackYearlyAmount,
              currency: paystackCurrency.currency,
              description: planData.description || undefined,
            });
            paystackUpdateData.paystackYearlyPlanCode = yearlyPlan.plan_code;
          }
          
          if (Object.keys(paystackUpdateData).length > 0) {
            await storage.updatePlan(newPlan.id, paystackUpdateData);
            const updatedPlan = await storage.getPlan(newPlan.id);
            if (updatedPlan) newPlan = updatedPlan;
          }
          gatewaySync.paystack = { status: 'success' };
        } catch (paystackError: any) {
          logger.error('❌ [Paystack] Error syncing plan to Paystack:', paystackError.message);
          gatewaySync.paystack = { status: 'failed', error: paystackError.message };
        }
      }
      
      gatewaySync.mercadopago = { status: 'skipped' };
      const mercadopagoConfigured = (await isMercadoPagoEnabled()) && (await isMercadoPagoConfigured());
      if (mercadopagoConfigured) {
        try {
          const mercadopagoCurrency = await getMercadoPagoCurrency();
          const baseUrl = process.env.BASE_URL || process.env.APP_URL;
          const mercadopagoUpdateData: any = {};
          
          if (baseUrl) {
            const mercadopagoMonthlyAmount = planData.mercadopagoMonthlyPrice ? parseFloat(planData.mercadopagoMonthlyPrice.toString()) : 0;
            if (mercadopagoMonthlyAmount > 0) {
              const monthlyPlan = await createMercadoPagoSubscriptionPlan({
                reason: `${planData.displayName} - Monthly`,
                autoRecurring: {
                  frequency: 1,
                  frequencyType: 'months',
                  transactionAmount: mercadopagoMonthlyAmount,
                  currencyId: mercadopagoCurrency.currency,
                },
                backUrl: `${baseUrl}/app/billing`,
              });
              mercadopagoUpdateData.mercadopagoMonthlyPlanId = monthlyPlan.id;
            }
            
            const mercadopagoYearlyAmount = planData.mercadopagoYearlyPrice ? parseFloat(planData.mercadopagoYearlyPrice.toString()) : 0;
            if (mercadopagoYearlyAmount > 0) {
              const yearlyPlan = await createMercadoPagoSubscriptionPlan({
                reason: `${planData.displayName} - Yearly`,
                autoRecurring: {
                  frequency: 12,
                  frequencyType: 'months',
                  transactionAmount: mercadopagoYearlyAmount,
                  currencyId: mercadopagoCurrency.currency,
                },
                backUrl: `${baseUrl}/app/billing`,
              });
              mercadopagoUpdateData.mercadopagoYearlyPlanId = yearlyPlan.id;
            }
            
            if (Object.keys(mercadopagoUpdateData).length > 0) {
              await storage.updatePlan(newPlan.id, mercadopagoUpdateData);
              const updatedPlan = await storage.getPlan(newPlan.id);
              if (updatedPlan) newPlan = updatedPlan;
            }
          }
          gatewaySync.mercadopago = { status: 'success' };
        } catch (mercadopagoError: any) {
          logger.error('❌ [MercadoPago] Error syncing plan to MercadoPago:', mercadopagoError.message);
          gatewaySync.mercadopago = { status: 'failed', error: mercadopagoError.message };
        }
      }
      res.json({ plan: newPlan, gatewaySync });
    } catch (error: any) {
      logger.error('Error creating plan:', error);
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: 'Validation failed', details: error.issues });
      }
      res.status(500).json({ error: 'Failed to create plan' });
    }
  });

  router.patch('/plans/:planId', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      // Convert price fields to strings (decimal fields expect strings)
      const bodyData = convertPriceFields(req.body);
      
      let updateData;
      try {
        updateData = insertPlanSchema.partial().parse(bodyData);
      } catch (validationError: any) {
        if (validationError.issues) {
          return res.status(400).json({ 
            error: 'Validation failed', 
            details: validationError.issues 
          });
        }
        throw validationError;
      }
      
      // Get existing plan to check for price changes
      const existingPlan = await storage.getPlan(planId);
      if (!existingPlan) {
        return res.status(404).json({ error: 'Plan not found' });
      }

      // An edit keeps a Titan Zero paid plan inside the approved catalogue, checked before any gateway call (#707).
      const commercialChange = resolveCommercialChange({
        body: req.body,
        saved: commercialShape({ ...existingPlan, ...updateData }),
        existingFeatures: existingPlan.features,
        stripeCurrency: await strictStripeCurrency(),
      });
      if (commercialChange.ok === false) {
        return res.status(400).json({ error: commercialChange.error });
      }
      if (commercialChange.features !== undefined) {
        updateData.features = commercialChange.features;
      }
      
      // Check which payment gateway is active
      const activeGateway = await getActivePaymentGateway();
      
      const gatewaySync: Record<string, { status: 'success' | 'failed' | 'skipped'; error?: string }> = {};

      // Always sync to Razorpay if configured and INR prices exist (independent of active gateway)
      gatewaySync.razorpay = { status: 'skipped' };
      const razorpayConfigured = (await isRazorpayEnabled()) && (await isRazorpayConfigured());
      if (razorpayConfigured) {
        try {
          // Force resync option - recreate all Razorpay plans (since they're immutable)
          const forceRazorpaySync = req.body.forceRazorpaySync === true;
          if (forceRazorpaySync) {
            logger.info(`🔄 [Razorpay] Force sync requested for plan ${planId} - will recreate all plans in INR`);
          }
          
          // Use INR-specific price fields for Razorpay (not USD prices)
          const newMonthlyInrPrice = updateData.razorpayMonthlyPrice?.toString();
          const oldMonthlyInrPrice = existingPlan.razorpayMonthlyPrice?.toString();
          const effectiveMonthlyInrPrice = newMonthlyInrPrice || oldMonthlyInrPrice;
          const effectiveMonthlyInrAmount = effectiveMonthlyInrPrice ? parseFloat(effectiveMonthlyInrPrice) : 0;
          const monthlyInrPriceChanged = newMonthlyInrPrice && newMonthlyInrPrice !== oldMonthlyInrPrice;
          const needsMonthlyPlan = !existingPlan.razorpayPlanId && effectiveMonthlyInrAmount > 0;
          
          // Handle monthly plan sync (Razorpay plans are immutable, so we create new ones)
          // Also resync if forceRazorpaySync is true
          const shouldResyncMonthlyRazorpay = forceRazorpaySync && effectiveMonthlyInrAmount > 0;
          if (effectiveMonthlyInrAmount > 0 && (monthlyInrPriceChanged || needsMonthlyPlan || shouldResyncMonthlyRazorpay)) {
            const priceAmount = monthlyInrPriceChanged ? parseFloat(newMonthlyInrPrice!) : effectiveMonthlyInrAmount;
            const monthlyPlan = await createRazorpayPlan({
              period: 'monthly',
              interval: 1,
              name: `${updateData.displayName || existingPlan.displayName} - Monthly`,
              amount: priceAmount,
              currency: 'INR',
              description: updateData.description || existingPlan.description || undefined,
              notes: {
                planId: planId,
                billingPeriod: 'monthly'
              }
            });
            updateData.razorpayPlanId = monthlyPlan.id;
            logger.info(`✅ [Razorpay] Created monthly plan ${monthlyPlan.id} with INR ${priceAmount}`);
          } else if (effectiveMonthlyInrAmount === 0 && existingPlan.razorpayPlanId) {
            updateData.razorpayPlanId = null;
            logger.info(`ℹ️ [Razorpay] Cleared monthly plan ID (no INR price)`);
          }
          
          // Use INR-specific yearly price field for Razorpay
          const newYearlyInrPrice = updateData.razorpayYearlyPrice?.toString();
          const oldYearlyInrPrice = existingPlan.razorpayYearlyPrice?.toString();
          const effectiveYearlyInrPrice = newYearlyInrPrice || oldYearlyInrPrice;
          const effectiveYearlyInrAmount = effectiveYearlyInrPrice ? parseFloat(effectiveYearlyInrPrice) : 0;
          const yearlyInrPriceChanged = newYearlyInrPrice && newYearlyInrPrice !== oldYearlyInrPrice;
          const needsYearlyPlan = !existingPlan.razorpayYearlyPlanId && effectiveYearlyInrAmount > 0;
          
          // Handle yearly plan sync (also resync if forceRazorpaySync is true)
          const shouldResyncYearlyRazorpay = forceRazorpaySync && effectiveYearlyInrAmount > 0;
          if (effectiveYearlyInrAmount > 0 && (yearlyInrPriceChanged || needsYearlyPlan || shouldResyncYearlyRazorpay)) {
            const priceAmount = yearlyInrPriceChanged ? parseFloat(newYearlyInrPrice!) : effectiveYearlyInrAmount;
            const yearlyPlan = await createRazorpayPlan({
              period: 'yearly',
              interval: 1,
              name: `${updateData.displayName || existingPlan.displayName} - Yearly`,
              amount: priceAmount,
              currency: 'INR',
              description: updateData.description || existingPlan.description || undefined,
              notes: {
                planId: planId,
                billingPeriod: 'yearly'
              }
            });
            updateData.razorpayYearlyPlanId = yearlyPlan.id;
            logger.info(`✅ [Razorpay] Created yearly plan ${yearlyPlan.id} with INR ${priceAmount}`);
          } else if (effectiveYearlyInrAmount === 0 && existingPlan.razorpayYearlyPlanId) {
            updateData.razorpayYearlyPlanId = null;
            logger.info(`ℹ️ [Razorpay] Cleared yearly plan ID (no INR price)`);
          }
          
          gatewaySync.razorpay = { status: 'success' };
        } catch (razorpayError: any) {
          logger.error('❌ [Razorpay] Error syncing plan to Razorpay:', razorpayError.message);
          gatewaySync.razorpay = { status: 'failed', error: razorpayError.message };
          // Continue with update without blocking
        }
      }
      
      // Sync to Stripe only if enabled and configured (independent of active gateway)
      gatewaySync.stripe = { status: 'skipped' };
      const stripeEnabledForUpdate = await isStripeEnabled();
      const stripe = stripeEnabledForUpdate ? await getStripeClient() : null;
      if (stripe) {
        try {
          const currency = await getDefaultCurrency();
          
          // Force resync option - recreate all Stripe prices in current currency
          // This is used after admin changes currency and needs to resync pricing
          const forceStripeSync = req.body.forceStripeSync === true;
          if (forceStripeSync) {
            logger.info(`🔄 [Stripe] Force sync requested for plan ${planId} - will recreate all prices in ${currency}`);
          }
          
          // Check if we need to create a new Stripe product (if none exists)
          let stripeProductId = existingPlan.stripeProductId;
          
          if (!stripeProductId) {
            // Create new Stripe Product
            const stripeProduct = await stripe.products.create({
              name: updateData.displayName || existingPlan.displayName,
              description: updateData.description || existingPlan.description || undefined,
              metadata: {
                planId: planId,
                planName: updateData.name || existingPlan.name
              }
            });
            stripeProductId = stripeProduct.id;
            updateData.stripeProductId = stripeProductId;
            logger.info(`✅ [Stripe] Created new product ${stripeProductId} for plan ${planId}`);
          } else {
            // Update existing product if name/description changed
            if (updateData.displayName || updateData.description) {
              await stripe.products.update(stripeProductId, {
                name: updateData.displayName || existingPlan.displayName,
                description: updateData.description || existingPlan.description || undefined
              });
              logger.info(`✅ [Stripe] Updated product ${stripeProductId}`);
            }
          }
          
          // Check if monthly price needs to be created/updated
          const newMonthlyPrice = updateData.monthlyPrice?.toString();
          const oldMonthlyPrice = existingPlan.monthlyPrice?.toString();
          const effectiveMonthlyPrice = newMonthlyPrice || oldMonthlyPrice;
          const effectiveMonthlyAmount = effectiveMonthlyPrice ? parseFloat(effectiveMonthlyPrice) : 0;
          const monthlyPriceChanged = newMonthlyPrice && newMonthlyPrice !== oldMonthlyPrice;
          const needsMonthlyPrice = !existingPlan.stripeMonthlyPriceId && effectiveMonthlyAmount > 0;
          
          // Handle monthly price sync (also resync if forceStripeSync is true and there's an existing price)
          const shouldResyncMonthly = forceStripeSync && existingPlan.stripeMonthlyPriceId && effectiveMonthlyAmount > 0;
          if (effectiveMonthlyAmount > 0 && (monthlyPriceChanged || needsMonthlyPrice || shouldResyncMonthly)) {
            // Archive old monthly price if exists (always archive before creating new)
            if (existingPlan.stripeMonthlyPriceId) {
              try {
                await stripe.prices.update(existingPlan.stripeMonthlyPriceId, { active: false });
                logger.info(`📦 [Stripe] Archived old monthly price ${existingPlan.stripeMonthlyPriceId}`);
              } catch (archiveErr: any) {
                logger.warn(`⚠️ [Stripe] Could not archive old monthly price: ${archiveErr.message}`);
              }
            }
            
            // Create new monthly price
            const priceAmount = monthlyPriceChanged ? newMonthlyPrice! : effectiveMonthlyPrice!;
            const monthlyPrice = await stripe.prices.create({
              product: stripeProductId!,
              unit_amount: Math.round(parseFloat(priceAmount) * 100),
              currency: currency.toLowerCase(),
              recurring: {
                interval: 'month'
              },
              metadata: {
                planId: planId,
                billingPeriod: 'monthly'
              }
            });
            updateData.stripeMonthlyPriceId = monthlyPrice.id;
            logger.info(`✅ [Stripe] Created new monthly price ${monthlyPrice.id} ($${priceAmount})`);
          } else if (effectiveMonthlyAmount === 0 && existingPlan.stripeMonthlyPriceId) {
            // Transitioning to free plan - archive existing price and clear ID
            try {
              await stripe.prices.update(existingPlan.stripeMonthlyPriceId, { active: false });
              logger.info(`📦 [Stripe] Archived monthly price ${existingPlan.stripeMonthlyPriceId} (plan now free)`);
            } catch (archiveErr: any) {
              logger.warn(`⚠️ [Stripe] Could not archive monthly price: ${archiveErr.message}`);
            }
            updateData.stripeMonthlyPriceId = null;
            logger.info(`ℹ️ [Stripe] Cleared monthly price ID for free plan`);
          }
          
          // Check if yearly price needs to be created/updated
          const newYearlyPrice = updateData.yearlyPrice?.toString();
          const oldYearlyPrice = existingPlan.yearlyPrice?.toString();
          const effectiveYearlyPrice = newYearlyPrice || oldYearlyPrice;
          const effectiveYearlyAmount = effectiveYearlyPrice ? parseFloat(effectiveYearlyPrice) : 0;
          const yearlyPriceChanged = newYearlyPrice && newYearlyPrice !== oldYearlyPrice;
          const needsYearlyPrice = !existingPlan.stripeYearlyPriceId && effectiveYearlyAmount > 0;
          
          // Handle yearly price sync (also resync if forceStripeSync is true and there's an existing price)
          const shouldResyncYearly = forceStripeSync && existingPlan.stripeYearlyPriceId && effectiveYearlyAmount > 0;
          if (effectiveYearlyAmount > 0 && (yearlyPriceChanged || needsYearlyPrice || shouldResyncYearly)) {
            // Archive old yearly price if exists (always archive before creating new)
            if (existingPlan.stripeYearlyPriceId) {
              try {
                await stripe.prices.update(existingPlan.stripeYearlyPriceId, { active: false });
                logger.info(`📦 [Stripe] Archived old yearly price ${existingPlan.stripeYearlyPriceId}`);
              } catch (archiveErr: any) {
                logger.warn(`⚠️ [Stripe] Could not archive old yearly price: ${archiveErr.message}`);
              }
            }
            
            // Create new yearly price
            const priceAmount = yearlyPriceChanged ? newYearlyPrice! : effectiveYearlyPrice!;
            const yearlyPrice = await stripe.prices.create({
              product: stripeProductId!,
              unit_amount: Math.round(parseFloat(priceAmount) * 100),
              currency: currency.toLowerCase(),
              recurring: {
                interval: 'year'
              },
              metadata: {
                planId: planId,
                billingPeriod: 'yearly'
              }
            });
            updateData.stripeYearlyPriceId = yearlyPrice.id;
            logger.info(`✅ [Stripe] Created new yearly price ${yearlyPrice.id} ($${priceAmount})`);
          } else if (effectiveYearlyAmount === 0 && existingPlan.stripeYearlyPriceId) {
            // Transitioning to free plan - archive existing price and clear ID
            try {
              await stripe.prices.update(existingPlan.stripeYearlyPriceId, { active: false });
              logger.info(`📦 [Stripe] Archived yearly price ${existingPlan.stripeYearlyPriceId} (plan now free)`);
            } catch (archiveErr: any) {
              logger.warn(`⚠️ [Stripe] Could not archive yearly price: ${archiveErr.message}`);
            }
            updateData.stripeYearlyPriceId = null;
            logger.info(`ℹ️ [Stripe] Cleared yearly price ID for free plan`);
          }
          
          gatewaySync.stripe = { status: 'success' };
        } catch (stripeError: any) {
          logger.error('❌ [Stripe] Error syncing plan update to Stripe:', stripeError.message);
          gatewaySync.stripe = { status: 'failed', error: stripeError.message };
          // Continue with update without blocking
        }
      } else {
        logger.warn('ℹ️ [Stripe] No Stripe key configured, skipping plan sync');
      }
      
      await storage.updatePlan(planId, updateData);
      
      // Fetch updated plan to return
      const updatedPlan = await storage.getPlan(planId);
      // PayPal, Paystack, and MercadoPago have dedicated sync endpoints
      // (POST /plans/:planId/sync/paypal, etc.) and are not synced in the PATCH route.
      gatewaySync.paypal = gatewaySync.paypal || { status: 'skipped' };
      gatewaySync.paystack = gatewaySync.paystack || { status: 'skipped' };
      gatewaySync.mercadopago = gatewaySync.mercadopago || { status: 'skipped' };
      res.json({ success: true, plan: updatedPlan, gatewaySync });
    } catch (error: any) {
      logger.error('Error updating plan:', error);
      // Return 400 for validation errors, 500 for internal errors
      if (error.name === 'ZodError') {
        return res.status(400).json({ 
          error: 'Validation failed', 
          details: error.issues 
        });
      }
      res.status(500).json({ 
        error: 'Failed to update plan'
      });
    }
  });

  router.get('/plans/:planId/users', requireAdminPermission('billing', 'plans', 'read'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const allUsers = await storage.getAllUsers();
      const usersOnPlan = allUsers.filter(user => {
        return user.planType && user.planType.toLowerCase() === plan.name.toLowerCase();
      });
      
      res.json({
        planId,
        planName: plan.displayName,
        userCount: usersOnPlan.length,
        users: usersOnPlan.map(u => ({ id: u.id, name: u.name, email: u.email }))
      });
    } catch (error: any) {
      logger.error('Error fetching plan users:', error);
      res.status(500).json({ error: 'Failed to fetch plan users' });
    }
  });

  router.post('/plans/:planId/migrate', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      const { targetPlanId } = req.body;
      
      if (!targetPlanId) {
        return res.status(400).json({ error: 'Target plan ID is required' });
      }
      
      const sourcePlan = await storage.getPlan(planId);
      if (!sourcePlan) {
        return res.status(404).json({ error: 'Source plan not found' });
      }
      
      const targetPlan = await storage.getPlan(targetPlanId);
      if (!targetPlan) {
        return res.status(404).json({ error: 'Target plan not found' });
      }
      
      const allUsers = await storage.getAllUsers();
      const usersOnPlan = allUsers.filter(user => {
        return user.planType && user.planType.toLowerCase() === sourcePlan.name.toLowerCase();
      });
      
      if (usersOnPlan.length === 0) {
        return res.json({ success: true, migratedCount: 0 });
      }
      
      const { users } = await import('@shared/schema');
      
      for (const user of usersOnPlan) {
        await db.update(users)
          .set({ planType: targetPlan.name })
          .where(eq(users.id, user.id));
      }
      
      res.json({
        success: true,
        migratedCount: usersOnPlan.length,
        targetPlanName: targetPlan.displayName
      });
    } catch (error: any) {
      logger.error('Error migrating users:', error);
      res.status(500).json({ error: 'Failed to migrate users' });
    }
  });

  router.delete('/plans/:planId', requireAdminPermission('billing', 'plans', 'delete'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const allUsers = await storage.getAllUsers();
      const usersOnPlan = allUsers.filter(user => {
        return user.planType && user.planType.toLowerCase() === plan.name.toLowerCase();
      });
      
      if (usersOnPlan.length > 0) {
        return res.status(400).json({ 
          error: 'USERS_NEED_MIGRATION',
          userCount: usersOnPlan.length,
          message: `${usersOnPlan.length} user(s) are currently subscribed to this plan. Please migrate them to another plan first.` 
        });
      }
      
      await storage.deletePlan(planId);
      res.json({ success: true });
    } catch (error: any) {
      logger.error('Error deleting plan:', error);
      res.status(500).json({ error: 'Failed to delete plan' });
    }
  });

  registerPlanSyncRoutes(router, { getStripeClient, getDefaultCurrency });
}
