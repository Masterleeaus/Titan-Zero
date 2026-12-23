// Split out of plans-routes.ts for issue #17 (no route file over about 800 lines). Paths, guards and responses are unchanged.
import { Router, Response } from 'express';
import { storage } from '../../storage';
import { AdminRequest, requireAdminPermission } from '../../middleware/admin-auth';
import { insertPlanSchema } from '@shared/schema';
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
import { commercialPlanProblem, readCommercialInput } from '../../engines/payment/commercial-catalogue';

export function registerPlanSyncRoutes(router: Router, deps: { getStripeClient: () => Promise<Stripe | null>; getDefaultCurrency: () => Promise<string> }): void {
  const { getStripeClient, getDefaultCurrency } = deps;
  // Stripe sync endpoint
  router.post('/plans/:planId/sync/stripe', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const stripe = await getStripeClient();
      if (!stripe) {
        return res.status(400).json({ error: 'Stripe is not configured' });
      }
      
      const currency = await getDefaultCurrency();
      // A Titan Zero paid plan is only ever priced in AUD at its approved price (#707). Activation is checked on save.
      const commercial = readCommercialInput(plan.features);
      if (commercial) {
        const problem = commercialPlanProblem({
          name: plan.name, monthlyPrice: plan.monthlyPrice, yearlyPrice: plan.yearlyPrice, isActive: false,
          otherGatewayPrices: [],
        }, commercial, currency);
        if (problem) {
          return res.status(400).json({ error: problem });
        }
      }
      const monthlyAmount = parseFloat(plan.monthlyPrice?.toString() || '0');
      const yearlyAmount = parseFloat(plan.yearlyPrice?.toString() || '0');
      
      let stripeProductId = plan.stripeProductId;
      
      // Create product if it doesn't exist
      if (!stripeProductId) {
        const stripeProduct = await stripe.products.create({
          name: plan.displayName,
          description: plan.description || undefined,
          metadata: { planId: plan.id, planName: plan.name }
        });
        stripeProductId = stripeProduct.id;
      }
      
      // Create or update monthly price
      let stripeMonthlyPriceId = plan.stripeMonthlyPriceId;
      if (monthlyAmount > 0 && !stripeMonthlyPriceId) {
        const monthlyPrice = await stripe.prices.create({
          product: stripeProductId,
          unit_amount: Math.round(monthlyAmount * 100),
          currency: currency.toLowerCase(),
          recurring: { interval: 'month' },
          metadata: { planId: plan.id, billingPeriod: 'monthly' }
        });
        stripeMonthlyPriceId = monthlyPrice.id;
      }
      
      // Create or update yearly price
      let stripeYearlyPriceId = plan.stripeYearlyPriceId;
      if (yearlyAmount > 0 && !stripeYearlyPriceId) {
        const yearlyPrice = await stripe.prices.create({
          product: stripeProductId,
          unit_amount: Math.round(yearlyAmount * 100),
          currency: currency.toLowerCase(),
          recurring: { interval: 'year' },
          metadata: { planId: plan.id, billingPeriod: 'yearly' }
        });
        stripeYearlyPriceId = yearlyPrice.id;
      }
      
      await storage.updatePlan(planId, {
        stripeProductId,
        stripeMonthlyPriceId,
        stripeYearlyPriceId
      });
      
      logger.info(`✅ [Stripe] Synced plan ${planId} with product ${stripeProductId}`);
      
      res.json({ 
        success: true, 
        stripeProductId,
        stripeMonthlyPriceId,
        stripeYearlyPriceId
      });
    } catch (error: any) {
      logger.error('Error syncing plan to Stripe:', error);
      res.status(500).json({ error: 'Failed to sync plan to Stripe' });
    }
  });

  // Razorpay sync endpoint
  router.post('/plans/:planId/sync/razorpay', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const razorpayConfigured = (await isRazorpayEnabled()) && (await isRazorpayConfigured());
      if (!razorpayConfigured) {
        return res.status(400).json({ error: 'Razorpay is not configured' });
      }
      
      const monthlyInrAmount = plan.razorpayMonthlyPrice ? parseFloat(plan.razorpayMonthlyPrice.toString()) : 0;
      const yearlyInrAmount = plan.razorpayYearlyPrice ? parseFloat(plan.razorpayYearlyPrice.toString()) : 0;
      
      let razorpayPlanId = plan.razorpayPlanId;
      let razorpayYearlyPlanId = plan.razorpayYearlyPlanId;
      
      if (monthlyInrAmount > 0) {
        if (!razorpayPlanId) {
          const monthlyPlan = await createRazorpayPlan({
            period: 'monthly',
            interval: 1,
            name: `${plan.displayName} - Monthly`,
            amount: monthlyInrAmount,
            currency: 'INR',
            description: plan.description || undefined,
            notes: { planId: plan.id, billingPeriod: 'monthly' }
          });
          razorpayPlanId = monthlyPlan.id;
          logger.info(`✅ [Razorpay] Created monthly plan ${monthlyPlan.id}`);
        } else {
          // Existing plan — check if price changed (Razorpay plans are immutable, create new if different)
          try {
            const existingRzpPlan = await fetchRazorpayPlan(razorpayPlanId);
            const existingAmountPaise = existingRzpPlan?.item?.amount;
            const desiredAmountPaise = Math.round(monthlyInrAmount * 100);
            if (existingAmountPaise !== desiredAmountPaise) {
              logger.info(`🔄 [Razorpay] Monthly price changed (${existingAmountPaise} → ${desiredAmountPaise} paise), creating new plan`);
              const monthlyPlan = await createRazorpayPlan({
                period: 'monthly',
                interval: 1,
                name: `${plan.displayName} - Monthly`,
                amount: monthlyInrAmount,
                currency: 'INR',
                description: plan.description || undefined,
                notes: { planId: plan.id, billingPeriod: 'monthly' }
              });
              razorpayPlanId = monthlyPlan.id;
              logger.info(`✅ [Razorpay] Created updated monthly plan ${monthlyPlan.id}`);
            } else {
              logger.info(`ℹ️ [Razorpay] Monthly price unchanged, keeping existing plan ${razorpayPlanId}`);
            }
          } catch (fetchErr: any) {
            logger.warn(`⚠️ [Razorpay] Could not verify monthly plan price, keeping existing: ${fetchErr.message}`);
          }
        }
      }
      
      if (yearlyInrAmount > 0) {
        if (!razorpayYearlyPlanId) {
          const yearlyPlan = await createRazorpayPlan({
            period: 'yearly',
            interval: 1,
            name: `${plan.displayName} - Yearly`,
            amount: yearlyInrAmount,
            currency: 'INR',
            description: plan.description || undefined,
            notes: { planId: plan.id, billingPeriod: 'yearly' }
          });
          razorpayYearlyPlanId = yearlyPlan.id;
          logger.info(`✅ [Razorpay] Created yearly plan ${yearlyPlan.id}`);
        } else {
          // Existing plan — check if price changed
          try {
            const existingRzpPlan = await fetchRazorpayPlan(razorpayYearlyPlanId);
            const existingAmountPaise = existingRzpPlan?.item?.amount;
            const desiredAmountPaise = Math.round(yearlyInrAmount * 100);
            if (existingAmountPaise !== desiredAmountPaise) {
              logger.info(`🔄 [Razorpay] Yearly price changed (${existingAmountPaise} → ${desiredAmountPaise} paise), creating new plan`);
              const yearlyPlan = await createRazorpayPlan({
                period: 'yearly',
                interval: 1,
                name: `${plan.displayName} - Yearly`,
                amount: yearlyInrAmount,
                currency: 'INR',
                description: plan.description || undefined,
                notes: { planId: plan.id, billingPeriod: 'yearly' }
              });
              razorpayYearlyPlanId = yearlyPlan.id;
              logger.info(`✅ [Razorpay] Created updated yearly plan ${yearlyPlan.id}`);
            } else {
              logger.info(`ℹ️ [Razorpay] Yearly price unchanged, keeping existing plan ${razorpayYearlyPlanId}`);
            }
          } catch (fetchErr: any) {
            logger.warn(`⚠️ [Razorpay] Could not verify yearly plan price, keeping existing: ${fetchErr.message}`);
          }
        }
      }
      
      await storage.updatePlan(planId, { razorpayPlanId, razorpayYearlyPlanId });
      
      res.json({ 
        success: true,
        razorpayPlanId,
        razorpayYearlyPlanId
      });
    } catch (error: any) {
      logger.error('Error syncing plan to Razorpay:', error);
      res.status(500).json({ error: 'Failed to sync plan to Razorpay' });
    }
  });

  // PayPal sync endpoint
  router.post('/plans/:planId/sync/paypal', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const paypalConfigured = (await isPayPalEnabled()) && (await isPayPalConfigured());
      if (!paypalConfigured) {
        return res.status(400).json({ error: 'PayPal is not configured' });
      }
      
      const paypalCurrency = await getPayPalCurrency();
      const paypalMonthlyAmount = plan.paypalMonthlyPrice ? parseFloat(plan.paypalMonthlyPrice.toString()) : 0;
      const paypalYearlyAmount = plan.paypalYearlyPrice ? parseFloat(plan.paypalYearlyPrice.toString()) : 0;
      
      let paypalProductId = plan.paypalProductId;
      let paypalMonthlyPlanId = plan.paypalMonthlyPlanId;
      let paypalYearlyPlanId = plan.paypalYearlyPlanId;
      
      if (!paypalProductId) {
        const paypalProduct = await createPayPalProduct({
          name: plan.displayName,
          description: plan.description || undefined,
          type: 'SERVICE',
        });
        paypalProductId = paypalProduct.id;
      }
      
      if (paypalMonthlyAmount > 0 && paypalProductId) {
        if (!paypalMonthlyPlanId) {
          const monthlyPlan = await createPayPalPlan({
            productId: paypalProductId,
            name: `${plan.displayName} - Monthly`,
            description: plan.description || undefined,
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
          paypalMonthlyPlanId = monthlyPlan.id;
          logger.info(`✅ [PayPal] Created monthly plan ${monthlyPlan.id}`);
        } else {
          // Existing plan — check if price changed; PayPal plans are immutable, deactivate old and create new
          try {
            const existingPpPlan = await fetchPayPalPlan(paypalMonthlyPlanId);
            const existingPrice = existingPpPlan?.billing_cycles?.[0]?.pricing_scheme?.fixed_price?.value;
            const desiredPrice = paypalMonthlyAmount.toFixed(2);
            if (existingPrice !== desiredPrice) {
              logger.info(`🔄 [PayPal] Monthly price changed (${existingPrice} → ${desiredPrice}), replacing plan`);
              try {
                await deactivatePayPalPlan(paypalMonthlyPlanId);
              } catch (deactivateErr: any) {
                logger.warn(`⚠️ [PayPal] Could not deactivate old monthly plan: ${deactivateErr.message}`);
              }
              const monthlyPlan = await createPayPalPlan({
                productId: paypalProductId,
                name: `${plan.displayName} - Monthly`,
                description: plan.description || undefined,
                billingCycles: [{
                  frequency: { interval_unit: 'MONTH', interval_count: 1 },
                  tenure_type: 'REGULAR',
                  sequence: 1,
                  total_cycles: 0,
                  pricing_scheme: {
                    fixed_price: { value: desiredPrice, currency_code: paypalCurrency.currency },
                  },
                }],
              });
              paypalMonthlyPlanId = monthlyPlan.id;
              logger.info(`✅ [PayPal] Created updated monthly plan ${monthlyPlan.id}`);
            } else {
              logger.info(`ℹ️ [PayPal] Monthly price unchanged, keeping existing plan ${paypalMonthlyPlanId}`);
            }
          } catch (fetchErr: any) {
            logger.warn(`⚠️ [PayPal] Could not verify monthly plan price, keeping existing: ${fetchErr.message}`);
          }
        }
      }
      
      if (paypalYearlyAmount > 0 && paypalProductId) {
        if (!paypalYearlyPlanId) {
          const yearlyPlan = await createPayPalPlan({
            productId: paypalProductId,
            name: `${plan.displayName} - Yearly`,
            description: plan.description || undefined,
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
          paypalYearlyPlanId = yearlyPlan.id;
          logger.info(`✅ [PayPal] Created yearly plan ${yearlyPlan.id}`);
        } else {
          // Existing plan — check if price changed
          try {
            const existingPpPlan = await fetchPayPalPlan(paypalYearlyPlanId);
            const existingPrice = existingPpPlan?.billing_cycles?.[0]?.pricing_scheme?.fixed_price?.value;
            const desiredPrice = paypalYearlyAmount.toFixed(2);
            if (existingPrice !== desiredPrice) {
              logger.info(`🔄 [PayPal] Yearly price changed (${existingPrice} → ${desiredPrice}), replacing plan`);
              try {
                await deactivatePayPalPlan(paypalYearlyPlanId);
              } catch (deactivateErr: any) {
                logger.warn(`⚠️ [PayPal] Could not deactivate old yearly plan: ${deactivateErr.message}`);
              }
              const yearlyPlan = await createPayPalPlan({
                productId: paypalProductId,
                name: `${plan.displayName} - Yearly`,
                description: plan.description || undefined,
                billingCycles: [{
                  frequency: { interval_unit: 'YEAR', interval_count: 1 },
                  tenure_type: 'REGULAR',
                  sequence: 1,
                  total_cycles: 0,
                  pricing_scheme: {
                    fixed_price: { value: desiredPrice, currency_code: paypalCurrency.currency },
                  },
                }],
              });
              paypalYearlyPlanId = yearlyPlan.id;
              logger.info(`✅ [PayPal] Created updated yearly plan ${yearlyPlan.id}`);
            } else {
              logger.info(`ℹ️ [PayPal] Yearly price unchanged, keeping existing plan ${paypalYearlyPlanId}`);
            }
          } catch (fetchErr: any) {
            logger.warn(`⚠️ [PayPal] Could not verify yearly plan price, keeping existing: ${fetchErr.message}`);
          }
        }
      }
      
      await storage.updatePlan(planId, { paypalProductId, paypalMonthlyPlanId, paypalYearlyPlanId });
      
      logger.info(`✅ [PayPal] Synced plan ${planId}`);
      
      res.json({ 
        success: true,
        paypalProductId,
        paypalMonthlyPlanId,
        paypalYearlyPlanId
      });
    } catch (error: any) {
      logger.error('Error syncing plan to PayPal:', error);
      res.status(500).json({ error: 'Failed to sync plan to PayPal' });
    }
  });

  // Paystack sync endpoint
  router.post('/plans/:planId/sync/paystack', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const paystackConfigured = (await isPaystackEnabled()) && (await isPaystackConfigured());
      if (!paystackConfigured) {
        return res.status(400).json({ error: 'Paystack is not configured' });
      }
      
      const paystackCurrency = await getPaystackCurrency();
      const PAYSTACK_MIN_AMOUNT = 1;
      
      const paystackMonthlyAmount = plan.paystackMonthlyPrice ? parseFloat(plan.paystackMonthlyPrice.toString()) : 0;
      const paystackYearlyAmount = plan.paystackYearlyPrice ? parseFloat(plan.paystackYearlyPrice.toString()) : 0;
      
      let paystackMonthlyPlanCode = plan.paystackMonthlyPlanCode;
      let paystackYearlyPlanCode = plan.paystackYearlyPlanCode;
      
      if (paystackMonthlyAmount >= PAYSTACK_MIN_AMOUNT && !paystackMonthlyPlanCode) {
        const monthlyPlan = await createPaystackPlan({
          name: `${plan.displayName} - Monthly`,
          interval: 'monthly',
          amount: paystackMonthlyAmount,
          currency: paystackCurrency.currency,
          description: plan.description || undefined,
        });
        paystackMonthlyPlanCode = monthlyPlan.plan_code;
      }
      
      if (paystackYearlyAmount >= PAYSTACK_MIN_AMOUNT && !paystackYearlyPlanCode) {
        const yearlyPlan = await createPaystackPlan({
          name: `${plan.displayName} - Yearly`,
          interval: 'annually',
          amount: paystackYearlyAmount,
          currency: paystackCurrency.currency,
          description: plan.description || undefined,
        });
        paystackYearlyPlanCode = yearlyPlan.plan_code;
      }
      
      await storage.updatePlan(planId, { paystackMonthlyPlanCode, paystackYearlyPlanCode });
      
      logger.info(`✅ [Paystack] Synced plan ${planId}`);
      
      res.json({ 
        success: true,
        paystackMonthlyPlanCode,
        paystackYearlyPlanCode
      });
    } catch (error: any) {
      logger.error('Error syncing plan to Paystack:', error);
      res.status(500).json({ error: 'Failed to sync plan to Paystack' });
    }
  });

  // MercadoPago sync endpoint
  router.post('/plans/:planId/sync/mercadopago', requireAdminPermission('billing', 'plans', 'update'), async (req: AdminRequest, res: Response) => {
    try {
      const { planId } = req.params;
      
      const plan = await storage.getPlan(planId);
      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }
      
      const mercadopagoConfigured = (await isMercadoPagoEnabled()) && (await isMercadoPagoConfigured());
      if (!mercadopagoConfigured) {
        return res.status(400).json({ error: 'MercadoPago is not configured' });
      }
      
      const mercadopagoCurrency = await getMercadoPagoCurrency();
      const baseUrl = process.env.BASE_URL || process.env.APP_URL;
      
      if (!baseUrl) {
        return res.status(400).json({ error: 'BASE_URL is not configured' });
      }
      
      const mercadopagoMonthlyAmount = plan.mercadopagoMonthlyPrice ? parseFloat(plan.mercadopagoMonthlyPrice.toString()) : 0;
      const mercadopagoYearlyAmount = plan.mercadopagoYearlyPrice ? parseFloat(plan.mercadopagoYearlyPrice.toString()) : 0;
      
      let mercadopagoMonthlyPlanId = plan.mercadopagoMonthlyPlanId;
      let mercadopagoYearlyPlanId = plan.mercadopagoYearlyPlanId;
      
      if (mercadopagoMonthlyAmount > 0 && !mercadopagoMonthlyPlanId) {
        const monthlyPlan = await createMercadoPagoSubscriptionPlan({
          reason: `${plan.displayName} - Monthly`,
          autoRecurring: {
            frequency: 1,
            frequencyType: 'months',
            transactionAmount: mercadopagoMonthlyAmount,
            currencyId: mercadopagoCurrency.currency,
          },
          backUrl: `${baseUrl}/app/billing`,
        });
        mercadopagoMonthlyPlanId = monthlyPlan.id;
      }
      
      if (mercadopagoYearlyAmount > 0 && !mercadopagoYearlyPlanId) {
        const yearlyPlan = await createMercadoPagoSubscriptionPlan({
          reason: `${plan.displayName} - Yearly`,
          autoRecurring: {
            frequency: 12,
            frequencyType: 'months',
            transactionAmount: mercadopagoYearlyAmount,
            currencyId: mercadopagoCurrency.currency,
          },
          backUrl: `${baseUrl}/app/billing`,
        });
        mercadopagoYearlyPlanId = yearlyPlan.id;
      }
      
      await storage.updatePlan(planId, { mercadopagoMonthlyPlanId, mercadopagoYearlyPlanId });
      
      logger.info(`✅ [MercadoPago] Synced plan ${planId}`);
      
      res.json({ 
        success: true,
        mercadopagoMonthlyPlanId,
        mercadopagoYearlyPlanId
      });
    } catch (error: any) {
      logger.error('Error syncing plan to MercadoPago:', error);
      res.status(500).json({ error: 'Failed to sync plan to MercadoPago' });
    }
  });
}
