import type { Express } from "express";
import { stripeRouter, razorpayRouter, paypalRouter, paystackRouter, mercadopagoRouter } from "../../engines/payment";
import { authenticateToken } from "../../middleware/auth";
import { STRIPE_CHECKOUT_PATH, SUBSCRIPTION_NEW_SALE_PATHS, STRIPE_PLAN_CHANGE_PATH, stripeCheckoutSaleHold, subscriptionSalesPaused, subscriptionPlanChangePaused } from "../../engines/payment/subscription-sale-hold";

export function registerPaymentRoutes(app: Express): void {
  // Preserve the gateway authentication contract before refusing a sale. Credits pass to the existing gateway.
  app.post(STRIPE_CHECKOUT_PATH, authenticateToken, stripeCheckoutSaleHold);
  app.post([...SUBSCRIPTION_NEW_SALE_PATHS], authenticateToken, subscriptionSalesPaused);
  app.post(STRIPE_PLAN_CHANGE_PATH, authenticateToken, subscriptionPlanChangePaused);

  // Stripe routes
  app.use("/api/stripe", stripeRouter);

  // Razorpay routes (alternative payment gateway)
  app.use("/api/razorpay", razorpayRouter);

  // PayPal routes (global payment gateway)
  app.use("/api/paypal", paypalRouter);

  // Paystack routes (Africa payment gateway - NGN, GHS, ZAR, KES)
  app.use("/api/paystack", paystackRouter);

  // MercadoPago routes (Latin America payment gateway - BRL, MXN, ARS, CLP, COP)
  app.use("/api/mercadopago", mercadopagoRouter);
}
