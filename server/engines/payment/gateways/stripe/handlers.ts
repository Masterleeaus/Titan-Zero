'use strict';
/**
 * Stripe Webhook Event Handlers
 * Pure functions for processing webhook events
 */

import Stripe from 'stripe';
import { storage } from '../../../../storage';
import { NotificationService } from '../../../../services/notification-service';
import {
  applyPlanCredits,
  bindPlanBusiness,
  resolvePlanBusiness,
  syncFrontDeskPlanFromSubscription,
  syncUserWithSubscription,
  withPaymentEvent,
} from '../../../../services/membership-service';
import { emailService } from '../../../../services/email-service';
import { generateInvoiceForTransaction } from '../../invoice-service';
import { PaymentAuditService } from '../../audit';
import { getStripeCurrency, getStripeClient } from './service';
import { logger } from '../../../../utils/logger';
import {
  stripeInvoicePaymentIntentId,
  stripeInvoiceSubscriptionId,
  stripeSubscriptionPeriod,
} from '../../subscription-company';

/** The plugin's plan level follows the subscription; a failure here is logged and never undoes the payment. */
async function syncPluginLevel(companyId: string | null | undefined, planId: string | null | undefined, paid: boolean): Promise<void> {
  try {
    await syncFrontDeskPlanFromSubscription(companyId, planId, paid);
  } catch (error) {
    logger.error('[Stripe] Could not update the Front Desk plan level; an admin can set it by hand', error);
  }
}

import { PLUGIN_CHECKOUT_TYPE,dispatchPluginPaidInvoice } from '../../plugin-checkout';
import { productionPluginCheckoutService } from './plugin-routes';

export interface HandlerResult {
  success: boolean;
  action?: string;
  error?: string;
  userId?: string;
  transactionId?: string;
}

export async function handleCheckoutSessionCompleted(
  session: Stripe.Checkout.Session
): Promise<HandlerResult> {
  const metadata = session.metadata;
  if (metadata?.type === PLUGIN_CHECKOUT_TYPE) return productionPluginCheckoutService().complete(session);
  
  if (!metadata || !metadata.userId) {
    return { success: false, error: 'No userId in session metadata' };
  }

  if (metadata.type === 'subscription') {
    // One copy at a time, and a copy that finds the payment already recorded changes nothing (#707): the
    // webhook and the payment-result page can both deliver the same session, and Stripe redelivers events.
    const gatewayId = (session.payment_intent as string) || session.id;
    return withPaymentEvent(gatewayId, async () => {
      const existing = await storage.getPaymentTransactionByGatewayId('stripe', gatewayId);
      if (existing) {
        return { success: true, action: 'subscription_already_processed', userId: metadata.userId, transactionId: existing.id };
      }
      return handleSubscriptionCheckout(session, metadata);
    });
  } else if (metadata.type === 'credits') {
    // Stripe redelivers an event when a reply is slow or fails. A copy that finds the purchase already recorded
    // must not award the credits again (#1409): payment_transactions has no unique key on the gateway id.
    const gatewayId = (session.payment_intent as string) || session.id;
    return withPaymentEvent(gatewayId, async () => {
      const existing = await storage.getPaymentTransactionByGatewayId('stripe', gatewayId);
      if (existing) {
        return { success: true, action: 'credits_already_processed', userId: metadata.userId, transactionId: existing.id };
      }
      return handleCreditsCheckout(session, metadata);
    });
  }

  return { success: false, error: 'Unknown checkout type' };
}

async function handleSubscriptionCheckout(
  session: Stripe.Checkout.Session,
  metadata: Record<string, string>
): Promise<HandlerResult> {
  const stripe = await getStripeClient();
  if (!stripe) {
    return { success: false, error: 'Stripe not configured' };
  }

  const subscriptionId = session.subscription as string;
  const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId);
  
  // Current Stripe API versions keep the period on the subscription items (#707). Never invent one: without
  // Stripe's period the paid plan would start or end on a guess.
  const period = stripeSubscriptionPeriod(stripeSubscription);
  if (!period) {
    logger.error(`[Stripe] Subscription ${subscriptionId} has no billing period; checkout not applied`);
    return { success: false, error: 'Stripe subscription has no billing period' };
  }
  const periodStart = period.start;
  const periodEnd = period.end;

  // The business this plan pays for: the company chosen at checkout, only while the buyer still owns it (#707).
  const companyId = await resolvePlanBusiness(metadata.userId, metadata.companyId);
  if (!companyId) {
    logger.warn(`[Stripe] Subscription ${subscriptionId}: buyer does not own the checkout business; saved without a business, so no paid AI until an admin binds it`);
  }

  const subscriptionData = {
    userId: metadata.userId,
    planId: metadata.planId!,
    status: 'active',
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    stripeSubscriptionId: subscriptionId,
    cancelAtPeriodEnd: false,
    billingPeriod: metadata.billingPeriod || 'monthly',
  };
  
  let userSubId: string | undefined;
  
  // First, check if user already has a subscription (from any gateway)
  const existingSubscription = await storage.getUserSubscription(metadata.userId);
  
  if (existingSubscription) {
    // Update existing subscription instead of creating a duplicate
    logger.info(`[Stripe] Updating existing subscription ${existingSubscription.id} for user ${metadata.userId}`);
    await storage.updateUserSubscription(existingSubscription.id, {
      planId: subscriptionData.planId,
      status: subscriptionData.status,
      currentPeriodStart: subscriptionData.currentPeriodStart,
      currentPeriodEnd: subscriptionData.currentPeriodEnd,
      stripeSubscriptionId: subscriptionData.stripeSubscriptionId,
      cancelAtPeriodEnd: subscriptionData.cancelAtPeriodEnd,
      billingPeriod: subscriptionData.billingPeriod,
      // Clear other gateway IDs when switching to Stripe
      razorpaySubscriptionId: null,
      paypalSubscriptionId: null,
      paystackSubscriptionCode: null,
      paystackEmailToken: null,
      mercadopagoSubscriptionId: null,
    });
    userSubId = existingSubscription.id;
  } else {
    // No existing subscription, create new one
    try {
      const newSub = await storage.createUserSubscription(subscriptionData);
      userSubId = newSub.id;
    } catch (error: any) {
      if (!error.message?.includes('unique') && !error.message?.includes('duplicate')) {
        throw error;
      }
      logger.warn(`[Stripe] Subscription ${subscriptionId} already exists, skipping creation`);
      const existingSub = await storage.getUserSubscription(metadata.userId);
      userSubId = existingSub?.id;
    }
  }

  if (userSubId) {
    await bindPlanBusiness(userSubId, companyId);
    await syncPluginLevel(companyId, metadata.planId, true);
  }

  const plan = await storage.getPlan(metadata.planId!);
  if (plan) {
    await storage.updateUser(metadata.userId, {
      planType: plan.name,
      planExpiresAt: periodEnd,
    });

    await NotificationService.notifyMembershipUpgraded(metadata.userId, plan.name);

    // Apply plan credits (e.g., 500 credits for Pro plan)
    await applyPlanCredits(
      metadata.userId,
      plan.id,
      'stripe',
      session.payment_intent as string || session.id
    );

    const currencyConfig = await getStripeCurrency();
    const amount = (session.amount_total || 0) / 100;
    
    try {
      const newTransaction = await storage.createPaymentTransaction({
        userId: metadata.userId,
        type: 'subscription',
        gateway: 'stripe',
        gatewayTransactionId: session.payment_intent as string || session.id,
        gatewaySubscriptionId: subscriptionId,
        amount: amount.toFixed(2),
        currency: currencyConfig.currency.toUpperCase(),
        planId: plan.id,
        subscriptionId: userSubId,
        description: `${plan.displayName} Subscription`,
        billingPeriod: metadata.billingPeriod || 'monthly',
        status: 'completed',
        completedAt: new Date(),
      });
      
      await PaymentAuditService.logSubscriptionCreated(
        'stripe',
        metadata.userId,
        subscriptionId,
        plan.id,
        metadata.billingPeriod || 'monthly',
        { amount, currency: currencyConfig.currency }
      );
      
      try {
        await generateInvoiceForTransaction(newTransaction.id);
        await emailService.sendPurchaseConfirmation(newTransaction.id);
      } catch (emailError: any) {
        logger.error(`❌ [Stripe] Failed to send purchase confirmation email:`);
      }
      
      return { 
        success: true, 
        action: 'subscription_created',
        userId: metadata.userId,
        transactionId: newTransaction.id,
      };
    } catch (txError: any) {
      if (!txError.message?.includes('unique') && !txError.message?.includes('duplicate')) {
        throw txError;
      }
      return { success: true, action: 'subscription_already_processed', userId: metadata.userId };
    }
  }

  return { success: false, error: 'Plan not found' };
}

async function handleCreditsCheckout(
  session: Stripe.Checkout.Session,
  metadata: Record<string, string>
): Promise<HandlerResult> {
  const packageId = metadata.packageId;
  const credits = parseInt(metadata.credits || '0', 10);
  
  if (!packageId || !credits) {
    return { success: false, error: 'Invalid credits metadata' };
  }

  const pkg = await storage.getCreditPackage(packageId);
  if (!pkg) {
    return { success: false, error: 'Package not found' };
  }

  const currencyConfig = await getStripeCurrency();
  const amount = (session.amount_total || 0) / 100;
  
  try {
    const newTransaction = await storage.createPaymentTransaction({
      userId: metadata.userId,
      type: 'credits',
      gateway: 'stripe',
      gatewayTransactionId: session.payment_intent as string || session.id,
      amount: amount.toFixed(2),
      currency: currencyConfig.currency.toUpperCase(),
      creditPackageId: packageId,
      creditsAwarded: credits,
      description: `${pkg.name} Credit Purchase`,
      status: 'completed',
      completedAt: new Date(),
    });

    await storage.addCreditsAtomic(
      metadata.userId,
      credits,
      `Purchased ${pkg.name}`,
      session.payment_intent as string || session.id
    );

    await PaymentAuditService.logCreditsAwarded(
      'stripe',
      metadata.userId,
      newTransaction.id,
      credits,
      { packageName: pkg.name, amount }
    );

    try {
      await generateInvoiceForTransaction(newTransaction.id);
      await emailService.sendPurchaseConfirmation(newTransaction.id);
    } catch (emailError: any) {
      logger.error(`❌ [Stripe] Failed to send purchase confirmation:`);
    }

    return { 
      success: true, 
      action: 'credits_awarded',
      userId: metadata.userId,
      transactionId: newTransaction.id,
    };
  } catch (error: any) {
    if (error.message?.includes('unique') || error.message?.includes('duplicate')) {
      return { success: true, action: 'credits_already_processed', userId: metadata.userId };
    }
    throw error;
  }
}

export async function handleInvoicePaymentSucceeded(
  invoice: Stripe.Invoice
): Promise<HandlerResult> {
  if (invoice.billing_reason === 'subscription_create' && stripeInvoiceSubscriptionId(invoice)) {
    const stripe = await getStripeClient();
    if (!stripe) throw new Error('Stripe not configured for initial invoice');
    const pluginReceipt = await dispatchPluginPaidInvoice(invoice,stripe,productionPluginCheckoutService());
    if (pluginReceipt) return pluginReceipt;
  }
  if ((invoice as any).billing_reason !== 'subscription_cycle') {
    return { success: true, action: 'not_renewal_invoice' };
  }
  // A redelivered renewal must not record the payment twice (#707).
  const gatewayId = stripeInvoicePaymentIntentId(invoice) || invoice.id;
  return withPaymentEvent(gatewayId, async () => {
    const existing = await storage.getPaymentTransactionByGatewayId('stripe', gatewayId);
    if (existing) {
      return { success: true, action: 'renewal_already_processed', userId: existing.userId, transactionId: existing.id };
    }
    return applyRenewal(invoice);
  });
}

async function applyRenewal(invoice: Stripe.Invoice): Promise<HandlerResult> {

  const stripe = await getStripeClient();
  if (!stripe) {
    return { success: false, error: 'Stripe not configured' };
  }

  const subscriptionId = stripeInvoiceSubscriptionId(invoice);
  if (!subscriptionId) {
    return { success: true, action: 'not_subscription_invoice' };
  }
  const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (stripeSubscription.metadata?.type === PLUGIN_CHECKOUT_TYPE) return (await dispatchPluginPaidInvoice(invoice,stripe,productionPluginCheckoutService(),stripeSubscription))!;
  const userId = stripeSubscription.metadata.userId;
  
  if (!userId) {
    return { success: false, error: 'No userId in subscription metadata' };
  }

  const period = stripeSubscriptionPeriod(stripeSubscription);
  if (!period) {
    return { success: false, error: 'Stripe subscription has no billing period' };
  }

  const userSub = await storage.getUserSubscription(userId);
  // Only the user's current Stripe subscription renews their plan; an older one must not (#707).
  if (userSub && userSub.stripeSubscriptionId === subscriptionId) {
    await storage.updateUserSubscription(userSub.id, {
      currentPeriodStart: period.start,
      currentPeriodEnd: period.end,
      status: 'active',
    });
    await syncPluginLevel(userSub.companyId, userSub.planId, true);

    await storage.updateUser(userId, {
      planExpiresAt: period.end,
    });

    const currencyConfig = await getStripeCurrency();
    const amount = (invoice.amount_paid || 0) / 100;
    
    try {
      const newTransaction = await storage.createPaymentTransaction({
        userId,
        type: 'subscription',
        gateway: 'stripe',
        gatewayTransactionId: stripeInvoicePaymentIntentId(invoice) || invoice.id,
        gatewaySubscriptionId: subscriptionId,
        amount: amount.toFixed(2),
        currency: currencyConfig.currency.toUpperCase(),
        planId: userSub.planId,
        subscriptionId: userSub.id,
        description: `Subscription Renewal`,
        billingPeriod: userSub.billingPeriod || 'monthly',
        status: 'completed',
        completedAt: new Date(),
      });

      await PaymentAuditService.logSubscriptionRenewed(
        'stripe',
        userId,
        subscriptionId,
        amount,
        currencyConfig.currency
      );

      try {
        await generateInvoiceForTransaction(newTransaction.id);
        await emailService.sendPurchaseConfirmation(newTransaction.id);
      } catch (emailError: any) {
        logger.error(`❌ [Stripe] Failed to send renewal email:`);
      }

      return { 
        success: true, 
        action: 'subscription_renewed',
        userId,
        transactionId: newTransaction.id,
      };
    } catch (txError: any) {
      if (!txError.message?.includes('unique') && !txError.message?.includes('duplicate')) {
        throw txError;
      }
      return { success: true, action: 'renewal_already_processed', userId };
    }
  }

  return { success: false, error: 'User subscription not found' };
}

export async function handleInvoicePaymentFailed(
  invoice: Stripe.Invoice
): Promise<HandlerResult> {
  const stripe = await getStripeClient();
  if (!stripe) {
    return { success: false, error: 'Stripe not configured' };
  }

  const subscriptionId = stripeInvoiceSubscriptionId(invoice);
  if (!subscriptionId) {
    return { success: true, action: 'not_subscription_invoice' };
  }

  const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (stripeSubscription.metadata?.type === PLUGIN_CHECKOUT_TYPE) return (await productionPluginCheckoutService().lifecycle(stripeSubscription,'payment_failed',invoice))!;
  const userId = stripeSubscription.metadata.userId;
  
  if (!userId) {
    return { success: false, error: 'No userId in subscription metadata' };
  }

  const userSub = await storage.getUserSubscription(userId);
  if (userSub && userSub.stripeSubscriptionId !== subscriptionId) {
    return { success: true, action: 'subscription_not_current', userId };
  }
  if (userSub) {
    await storage.updateUserSubscription(userSub.id, {
      status: 'past_due',
    });
    await syncPluginLevel(userSub.companyId, userSub.planId, false);

    await PaymentAuditService.logPaymentFailed(
      'stripe',
      userId,
      'Subscription renewal failed',
      { subscriptionId, invoiceId: invoice.id }
    );

    try {
      const amount = ((invoice.amount_due || 0) / 100).toFixed(2);
      await emailService.sendPaymentFailed(userId, amount, 'Subscription renewal failed');
    } catch (emailError: any) {
      logger.error(`❌ [Stripe] Failed to send payment failed email:`);
    }

    return { success: true, action: 'subscription_past_due', userId };
  }

  return { success: false, error: 'User subscription not found' };
}

export async function handleSubscriptionDeleted(
  subscription: Stripe.Subscription
): Promise<HandlerResult> {
  if (subscription.metadata?.type === PLUGIN_CHECKOUT_TYPE) return (await productionPluginCheckoutService().lifecycle(subscription,'deleted'))!;
  const userId = subscription.metadata.userId;
  
  if (!userId) {
    return { success: false, error: 'No userId in subscription metadata' };
  }

  const userSub = await storage.getUserSubscription(userId);
  // A replaced, older Stripe subscription ending must not cancel the current plan (#707).
  if (userSub && userSub.stripeSubscriptionId !== subscription.id) {
    return { success: true, action: 'subscription_not_current', userId };
  }
  if (userSub) {
    await storage.updateUserSubscription(userSub.id, {
      status: 'cancelled',
      cancelAtPeriodEnd: false,
    });
    await syncPluginLevel(userSub.companyId, userSub.planId, false);

    await syncUserWithSubscription(userId);

    await PaymentAuditService.logSubscriptionCancelled(
      'stripe',
      userId,
      subscription.id,
      false,
      { reason: 'subscription_deleted' }
    );

    return { success: true, action: 'subscription_cancelled', userId };
  }

  return { success: false, error: 'User subscription not found' };
}

export async function handleSubscriptionUpdated(
  subscription: Stripe.Subscription
): Promise<HandlerResult> {
  if (subscription.metadata?.type === PLUGIN_CHECKOUT_TYPE) {
    const stripe = await getStripeClient();
    if (!stripe) throw Error('Plugin subscription verification unavailable');
    return (await productionPluginCheckoutService().lifecycle(await stripe.subscriptions.retrieve(subscription.id),'updated'))!;
  }
  const userId = subscription.metadata.userId;
  
  if (!userId) {
    return { success: true, action: 'no_user_id' };
  }

  const userSub = await storage.getUserSubscription(userId);
  if (userSub && userSub.stripeSubscriptionId === subscription.id) {
    // Without Stripe's period, keep the stored one: falling back to "now" would end the paid plan at once.
    const period = stripeSubscriptionPeriod(subscription);
    await storage.updateUserSubscription(userSub.id, {
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      ...(period ? { currentPeriodStart: period.start, currentPeriodEnd: period.end } : {}),
    });

    return { success: true, action: 'subscription_updated', userId };
  }

  return { success: true, action: 'subscription_not_found' };
}

export async function handleChargeDispute(
  dispute: Stripe.Dispute
): Promise<HandlerResult> {
  const pluginDispute = await productionPluginCheckoutService().dispute(dispute);
  if (pluginDispute) return pluginDispute;

  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
  
  if (!chargeId) {
    return { success: false, error: 'No charge ID in dispute' };
  }

  // A redelivered dispute must not reverse the credits, record the chargeback or email the owner twice (#1409).
  return withPaymentEvent(`dispute:${dispute.id}`, () => applyChargeDispute(dispute, chargeId));
}

async function applyChargeDispute(dispute: Stripe.Dispute, chargeId: string): Promise<HandlerResult> {
  const transaction = await storage.getPaymentTransactionByGatewayId('stripe', chargeId);

  if (transaction) {
    const recorded = await storage.getTransactionRefunds(transaction.id);
    if (recorded.some((refund) => refund.gatewayRefundId === dispute.id)) {
      return { success: true, action: 'dispute_already_processed', userId: transaction.userId, transactionId: transaction.id };
    }
    const userId = transaction.userId;
    const user = await storage.getUser(userId);
    
    let creditsReversed = 0;
    if (transaction.type === 'credits' && transaction.creditsAwarded && user) {
      creditsReversed = transaction.creditsAwarded;
      const newCredits = Math.max(0, user.credits - creditsReversed);
      await storage.updateUserCredits(userId, newCredits);
    }
    
    await storage.createRefund({
      transactionId: transaction.id,
      userId,
      amount: transaction.amount,
      currency: transaction.currency,
      gateway: 'stripe',
      gatewayRefundId: dispute.id,
      reason: 'chargeback',
      initiatedBy: 'gateway',
      status: 'completed',
      creditsReversed: creditsReversed > 0 ? creditsReversed : undefined,
      metadata: {
        userSuspended: true,
        disputeReason: dispute.reason || 'unknown',
        disputeStatus: dispute.status,
        disputeAmount: dispute.amount,
      },
    });
    
    await storage.updatePaymentTransaction(transaction.id, { status: 'refunded' });
    await storage.updateUser(userId, { isActive: false });

    await PaymentAuditService.logDisputeOpened(
      'stripe',
      userId,
      transaction.id,
      dispute.id,
      dispute.amount / 100,
      transaction.currency,
      dispute.reason
    );
    
    try {
      await emailService.sendAccountSuspended(userId, `Chargeback dispute: ${dispute.reason || 'Unknown reason'}`);
    } catch (emailError: any) {
      logger.error(`❌ [Stripe] Failed to send account suspended email:`);
    }

    return { 
      success: true, 
      action: 'user_suspended_chargeback',
      userId,
      transactionId: transaction.id,
    };
  }

  return { success: false, error: 'Transaction not found for dispute' };
}

export async function handleChargeRefunded(
  charge: Stripe.Charge
): Promise<HandlerResult> {
  const pluginRefund = await productionPluginCheckoutService().refund(charge);
  if (pluginRefund) return pluginRefund;

  if (!charge.refunded) {
    return { success: true, action: 'not_fully_refunded' };
  }

  const transaction = await storage.getPaymentTransactionByGatewayId('stripe', charge.id);
  
  if (transaction) {
    const existingRefunds = await storage.getTransactionRefunds(transaction.id);
    if (existingRefunds.length > 0) {
      return { success: true, action: 'refund_already_exists' };
    }

    const userId = transaction.userId;
    const user = await storage.getUser(userId);
    
    let creditsReversed = 0;
    if (transaction.type === 'credits' && transaction.creditsAwarded && user) {
      creditsReversed = transaction.creditsAwarded;
      const newCredits = Math.max(0, user.credits - creditsReversed);
      await storage.updateUserCredits(userId, newCredits);
    }
    
    const refundId = charge.refunds?.data?.[0]?.id || `stripe_refund_${charge.id}`;
    
    await storage.createRefund({
      transactionId: transaction.id,
      userId,
      amount: transaction.amount,
      currency: transaction.currency,
      gateway: 'stripe',
      gatewayRefundId: refundId,
      reason: 'gateway_refund',
      initiatedBy: 'gateway',
      status: 'completed',
      creditsReversed: creditsReversed > 0 ? creditsReversed : undefined,
      metadata: {
        userSuspended: false,
        refundReason: charge.refunds?.data?.[0]?.reason || 'external_refund',
      },
    });
    
    await storage.updatePaymentTransaction(transaction.id, { status: 'refunded' });

    await PaymentAuditService.logRefundCompleted(
      'stripe',
      userId,
      transaction.id,
      refundId,
      parseFloat(transaction.amount),
      transaction.currency
    );

    return { 
      success: true, 
      action: 'external_refund_processed',
      userId,
      transactionId: transaction.id,
    };
  }

  return { success: false, error: 'Transaction not found for refund' };
}
