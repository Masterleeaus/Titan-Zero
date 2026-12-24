'use strict';
/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */

import { Router, Request, Response } from "express";
import { RouteContext, AuthRequest } from "./common";
import bcrypt from "bcrypt";
import { eq, desc, and, sql, inArray, gte, lt } from "drizzle-orm";
import { 
  users, plans, userSubscriptions,
  campaigns, contacts, calls, agents, paymentTransactions, creditTransactions
} from "@shared/schema";
import { NotificationService } from "../services/notification-service";
import { issueResetToken, canResetWithToken, issueSignupProof, canRegisterWithProof } from "./password-reset-binding";
import { generateOtpCode, hashOtpCode, verifyOtpCode } from "./otp-codes";
import { createPasswordResetRequestHandler } from "./password-reset-request";
import { checkSignupDuringOwnerInstall } from "./installer-guard";
import { logger } from '../utils/logger';
import { 
  createRefreshTokenData, 
  hashRefreshToken, 
  generateShortAccessToken,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  getRefreshTokenFromCookie,
  AUTH_CONSTANTS
} from "../middleware/auth";
import { registerAuthAccountRoutes } from './auth-account-routes';
import { registerAuthCompanyRoutes, resolveRefreshCompany } from './auth-company-routes';
import { refreshRateLimiter } from '../middleware/rateLimiter';
import { classifyRefreshToken } from '../auth/refresh-rotation';
import { finishPasswordLogin, registerTwoStepRoutes, twoStepAllowsRefresh } from './two-step-routes';
import { issueLoginSession } from './auth-session';
import { ensureFirstCompany } from './first-company';
import { cleanCompanyName, COMPANY_NAME_MAX_LENGTH } from './first-company-store';

export function createAuthRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { db, credentials, storage, authenticateToken, requireRole, generateTokenAsync, 
          checkUserActive, authRateLimiter, emailService } = ctx;

  async function blockSignupForOwnerInstall(res: Response): Promise<boolean> {
    const denial = await checkSignupDuringOwnerInstall({
      // Read committed database evidence, not the request or cached installer status.
      isInstalled: async () => (await db.select({ id: users.id }).from(users).limit(1)).length > 0,
    });
    if (!denial) return false;
    res.setHeader("Cache-Control", "no-store");
    res.status(denial.status).json({ error: denial.message });
    return true;
  }

  // ============================================
  // OTP ENDPOINTS FOR EMAIL VERIFICATION
  // ============================================

  router.post("/api/auth/send-otp", authRateLimiter, async (req: Request, res: Response) => {
    try {
      if (await blockSignupForOwnerInstall(res)) return;
      const { email, name } = req.body;

      if (!email) {
        return res.status(400).json({ error: "Email is required" });
      }

      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ error: "Email already registered" });
      }

      // Calculate cutoff time to avoid SQL injection via sql.raw
      const otpCutoffTime = new Date(Date.now() - 5 * 60 * 1000);
      const recentOtpCount = await credentials.countOtpsSince(email, otpCutoffTime);

      if (recentOtpCount >= 3) {
        return res.status(429).json({ error: "Too many OTP requests. Please try again in 5 minutes." });
      }

      const otpExpirySetting = await storage.getGlobalSetting('otp_expiry_minutes');
      const otpExpiryMinutes = typeof otpExpirySetting?.value === 'number' ? otpExpirySetting.value : 5;
      
      const otpCode = generateOtpCode();
      const expiresAt = new Date(Date.now() + otpExpiryMinutes * 60 * 1000);

      await credentials.createOtp({
        email,
        otpCode: hashOtpCode(email, otpCode),
        expiresAt,
      });

      logger.info(`[AUTH OTP DEBUG] OTP code generated for ${email}`, undefined, 'Auth');

      const delivery = await emailService.sendOTPEmail(email, otpCode, name, otpExpiryMinutes);
      if (!delivery.success) {
        return res.status(503).json({ error: "Could not send the verification code. Please try again." });
      }

      logger.info(`Sent verification code to ${email}`, undefined, 'Auth');
      
      res.json({ success: true, message: "Verification code sent to your email" });
    } catch (error: any) {
      logger.error('Send OTP error', error, 'Auth');
      res.status(500).json({ error: "Failed to send verification code" });
    }
  });

  router.post("/api/auth/verify-otp", authRateLimiter, async (req: Request, res: Response) => {
    try {
      if (await blockSignupForOwnerInstall(res)) return;
      const { email, otpCode } = req.body;

      if (!email || !otpCode) {
        return res.status(400).json({ error: "Email and OTP code are required" });
      }

      const otpRecord = await credentials.latestOtp(email, false);

      if (!otpRecord) {
        return res.status(404).json({ error: "No verification code found. Please request a new code." });
      }

      if (new Date() > otpRecord.expiresAt) {
        return res.status(400).json({ error: "Verification code has expired. Please request a new code." });
      }

      if (otpRecord.attempts >= 3) {
        return res.status(400).json({ error: "Too many incorrect attempts. Please request a new code." });
      }

      if (!verifyOtpCode({ email, presented: otpCode, stored: otpRecord.otpCode })) {
        const attempts = await credentials.recordOtpFailure(otpRecord.id, otpRecord.otpCode);
        if (attempts === null) return res.status(400).json({ error: "Verification code is no longer available. Please request a new code." });

        return res.status(400).json({ 
          error: `Invalid verification code. ${3 - attempts} attempts remaining.` 
        });
      }

      if (await storage.getUserByEmail(email)) {
        return res.status(400).json({ error: "Email already registered" });
      }
      const signupProof = issueSignupProof();
      if (!await credentials.markOtpVerified(otpRecord.id, otpRecord.otpCode, signupProof.hash)) {
        return res.status(400).json({ error: "Verification code is no longer available. Please request a new code." });
      }

      logger.info(`Email verified: ${email}`, undefined, 'Auth');
      
      res.setHeader("Cache-Control", "no-store");
      res.json({ success: true, message: "Email verified successfully", signupProof: signupProof.token });
    } catch (error: any) {
      logger.error('Verify OTP error', error, 'Auth');
      res.status(500).json({ error: "Failed to verify code" });
    }
  });

  // ============================================
  // FORGOT PASSWORD ENDPOINTS
  // ============================================

  router.post("/api/auth/forgot-password/send-otp", authRateLimiter, createPasswordResetRequestHandler({
    getUser: (email) => storage.getUserByEmail(email),
    getExpiryMinutes: async () => (await storage.getGlobalSetting('password_reset_expiry_minutes'))?.value,
    countOtpsSince: (email, since) => credentials.countOtpsSince(email, since),
    createOtp: (input) => credentials.createOtp(input),
    send: (email, code, name, expiryMinutes) => emailService.sendPasswordResetEmail(email, code, name, expiryMinutes),
  }));

  router.post("/api/auth/forgot-password/verify-otp", authRateLimiter, async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { email, otpCode } = req.body;

      if (!email || !otpCode) {
        return res.status(400).json({ error: "Email and OTP code are required" });
      }

      const otpRecord = await credentials.latestOtp(email, false);

      if (!otpRecord) {
        return res.status(404).json({ error: "No verification code found. Please request a new code." });
      }

      if (new Date() > otpRecord.expiresAt) {
        return res.status(400).json({ error: "Verification code has expired. Please request a new code." });
      }

      if (otpRecord.attempts >= 3) {
        return res.status(400).json({ error: "Too many incorrect attempts. Please request a new code." });
      }

      if (!verifyOtpCode({ email, presented: otpCode, stored: otpRecord.otpCode })) {
        const attempts = await credentials.recordOtpFailure(otpRecord.id, otpRecord.otpCode);
        if (attempts === null) return res.status(400).json({ error: "Verification code is no longer available. Please request a new code." });

        return res.status(400).json({ 
          error: `Invalid verification code. ${3 - attempts} attempts remaining.` 
        });
      }

      const { token: resetToken, hash: resetTokenHash } = issueResetToken();
      if (!await credentials.markOtpVerified(otpRecord.id, otpRecord.otpCode, resetTokenHash)) {
        return res.status(400).json({ error: "Verification code is no longer available. Please request a new code." });
      }

      logger.info(`Password reset: OTP verified for ${email}`, undefined, 'Auth');

      res.json({ success: true, message: "Verification successful", resetToken });
    } catch (error: any) {
      logger.error('Forgot password verify OTP error', error, 'Auth');
      res.status(500).json({ error: "Failed to verify code" });
    }
  });

  router.post("/api/auth/forgot-password/reset", authRateLimiter, async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { email, newPassword, resetToken } = req.body;

      if (!email || !newPassword || !resetToken) {
        return res.status(400).json({ error: "Email, reset token and new password are required" });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters" });
      }

      const verifiedOTP = await credentials.latestOtp(email, true);

      if (!verifiedOTP || !canResetWithToken({
        presentedToken: resetToken,
        storedHash: verifiedOTP.otpCode,
        verifiedAt: verifiedOTP.createdAt,
        now: new Date(),
      })) {
        return res.status(400).json({ error: "Password reset session expired. Please start over." });
      }

      const existingUser = await storage.getUserByEmail(email);
      if (!existingUser) {
        return res.status(404).json({ error: "User not found" });
      }

      const hashedPassword = await bcrypt.hash(newPassword, 10);
      
      if (!await credentials.resetPasswordWithProof({
        otpId: verifiedOTP.id, email, userId: existingUser.id,
        proofHash: verifiedOTP.otpCode, passwordHash: hashedPassword,
      })) {
        return res.status(400).json({ error: "Password reset session expired. Please start over." });
      }
      clearRefreshTokenCookie(res);

      logger.info(`Password reset: Password updated for ${email}`, undefined, 'Auth');
      
      res.json({ success: true, message: "Password has been reset successfully" });
    } catch (error: any) {
      logger.error('Password reset error', error, 'Auth');
      res.status(500).json({ error: "Failed to reset password" });
    }
  });

  // ============================================
  // REGISTRATION ENDPOINT
  // ============================================

  router.post("/api/auth/register", authRateLimiter, async (req: Request, res: Response) => {
    try {
      if (await blockSignupForOwnerInstall(res)) return;
      const { email, password, name, signupProof } = req.body;

      if (!email || !password || !name) {
        return res.status(400).json({ error: "Email, password, and name are required" });
      }

      // #697: the business name for the new account's own company. Optional; a default is used without it.
      const rawCompanyName = req.body?.companyName;
      const companyName = rawCompanyName === undefined || rawCompanyName === null || rawCompanyName === ""
        ? null
        : cleanCompanyName(rawCompanyName);
      if (rawCompanyName !== undefined && rawCompanyName !== null && rawCompanyName !== "" && !companyName) {
        return res.status(400).json({ error: `Company name must be 1 to ${COMPANY_NAME_MAX_LENGTH} characters` });
      }

      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ error: "Email already registered" });
      }

      const verifiedOTP = await credentials.latestOtp(email, true);

      if (!verifiedOTP || !canRegisterWithProof({
        presentedToken: signupProof, storedHash: verifiedOTP.otpCode,
        expiresAt: verifiedOTP.expiresAt, now: new Date(),
      })) {
        return res.status(400).json({ error: "Email verification proof missing or expired. Please request a new code." });
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      // Consume under the database guard before calling the existing user writer.
      // On failure before account creation, the user must request a fresh code.
      if (!await credentials.consumeSignupProof(verifiedOTP.id, email, verifiedOTP.otpCode)) {
        return res.status(400).json({ error: "Email verification proof missing or expired. Please request a new code." });
      }
      const user = await storage.createUser({
        email,
        password: hashedPassword,
        name,
        role: "user",
      });
      await credentials.afterUserCreated(user.id, hashedPassword);

      const [freePlan] = await db.select().from(plans).where(eq(plans.name, 'free')).limit(1);
      const initialCredits = freePlan?.includedCredits ?? 0;
      
      if (initialCredits > 0) {
        await storage.updateUserCredits(user.id, initialCredits);
      }
      
      if (freePlan) {
        const now = new Date();
        const oneYearFromNow = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
        await db.insert(userSubscriptions).values({
          userId: user.id,
          planId: freePlan.id,
          status: 'active',
          currentPeriodStart: now,
          currentPeriodEnd: oneYearFromNow,
          billingPeriod: 'monthly',
        });
        logger.info(`Registration: Created Free plan subscription for user ${user.id} with ${initialCredits} credits`, undefined, 'Auth');
      }

      await NotificationService.notifyWelcome(user.id, user.name);

      try {
        const emailResult = await emailService.sendWelcomeEmail(user.id);
        if (emailResult.success) {
          logger.info(`Welcome email sent successfully to user ${user.id}`, undefined, 'Auth');
        } else {
          logger.warn(`Welcome email not sent to user ${user.id}: ${emailResult.error}`, undefined, 'Auth');
        }
      } catch (emailError: any) {
        logger.error(`Exception sending welcome email to user ${user.id}`, emailError?.message || emailError, 'Auth');
      }

      // #697: the new account gets its own company, as owner, and the session acts for it.
      // If this step fails the account still exists and is signed in; issueLoginSession and every later
      // sign-in try again, so the person is never left with an account they can't use.
      try {
        await ensureFirstCompany(db, user.id, req, companyName);
      } catch (companyError) {
        logger.error(`Registration: could not create the first company for user ${user.id}`, companyError, 'Auth');
      }

      const signedIn = await storage.getUser(user.id);
      res.json(await issueLoginSession(ctx, req, res, signedIn!));
    } catch (error: any) {
      logger.error('Registration error', error, 'Auth');
      res.status(500).json({ error: "Registration failed" });
    }
  });

  // ============================================
  // ADMIN USER CREATION
  // ============================================

  router.post("/api/admin/users", authenticateToken, requireRole("admin"), async (req: AuthRequest, res: Response) => {
    try {
      const { email, password, name, role, credits } = req.body;

      if (!email || !password || !name || !role) {
        return res.status(400).json({ error: "Email, password, name, and role are required" });
      }

      const validRoles = ["user", "manager", "admin"];
      if (!validRoles.includes(role)) {
        return res.status(400).json({ error: "Invalid role" });
      }

      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ error: "Email already registered" });
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      const user = await storage.createUser({
        email,
        password: hashedPassword,
        name,
        role,
      });
      await credentials.afterUserCreated(user.id, hashedPassword);

      const [freePlan] = await db.select().from(plans).where(eq(plans.name, 'free')).limit(1);
      
      const initialCredits = credits !== undefined ? credits : (freePlan?.includedCredits ?? 0);
      
      if (initialCredits > 0) {
        await storage.updateUserCredits(user.id, initialCredits);
      }
      
      if (freePlan) {
        const now = new Date();
        const oneYearFromNow = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
        await db.insert(userSubscriptions).values({
          userId: user.id,
          planId: freePlan.id,
          status: 'active',
          currentPeriodStart: now,
          currentPeriodEnd: oneYearFromNow,
          billingPeriod: 'monthly',
        });
      }

      const updatedUser = await storage.getUser(user.id);
      res.json({
        user: { id: updatedUser!.id, email: updatedUser!.email, name: updatedUser!.name, role: updatedUser!.role, credits: updatedUser!.credits },
      });
    } catch (error: any) {
      logger.error('Create user error', error, 'Auth');
      res.status(500).json({ error: "Failed to create user" });
    }
  });

  // ============================================
  // LOGIN ENDPOINT
  // ============================================

  router.post("/api/auth/login", authRateLimiter, async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required" });
      }

      const user = await storage.getUserByEmail(email);
      if (!user) {
        return res.status(401).json({ error: "Invalid credentials" });
      }

      logger.debug('Login user from DB', { id: user.id, email: user.email, role: user.role }, 'Auth');

      const passwordHash = await credentials.getPasswordHash(user.id);
      const validPassword = passwordHash ? await bcrypt.compare(password, passwordHash) : false;
      if (!validPassword) {
        return res.status(401).json({ error: "Invalid credentials" });
      }

      if (user.isActive === false) {
        logger.info(`Login blocked: User ${user.id} account is suspended`, undefined, 'Auth');
        return res.status(403).json({ 
          error: "Your account has been suspended. Please contact support for assistance.",
          code: "ACCOUNT_SUSPENDED"
        });
      }

      // #471 phase 4: two-step login decides the whole response: a session, a challenge token when a code
      // is needed, or a refusal for a platform admin when two-step cannot run (it fails closed).
      return finishPasswordLogin(ctx, req, res, user);
    } catch (error: any) {
      logger.error('Login error', error, 'Auth');
      res.status(500).json({ error: "Login failed" });
    }
  });

  // ============================================
  // REFRESH TOKEN ENDPOINT
  // ============================================

  router.post("/api/auth/refresh", refreshRateLimiter, async (req: Request, res: Response) => {
    try {
      // Read refresh token from HttpOnly cookie (more secure than request body)
      const refreshToken = getRefreshTokenFromCookie(req);

      if (!refreshToken) {
        return res.status(400).json({ error: "Refresh token is required" });
      }

      const hashedToken = hashRefreshToken(refreshToken);
      const now = new Date();

      // #471 phase 6: every refresh replaces the token. See server/auth/refresh-rotation.ts.
      const tokenRecord = await credentials.findRefreshTokenByHash(hashedToken);
      const state = classifyRefreshToken(tokenRecord, now);

      if (state === "missing" || !tokenRecord) {
        clearRefreshTokenCookie(res);
        return res.status(401).json({ error: "Invalid refresh token" });
      }

      if (state === "expired") {
        await credentials.invalidateRefreshToken(tokenRecord.id);
        clearRefreshTokenCookie(res);
        return res.status(401).json({ error: "Refresh token has expired" });
      }

      if (state === "reused") {
        // A token that was replaced earlier came back: someone may hold a copy. End every session.
        await credentials.invalidateAllRefreshTokensForUser(tokenRecord.userId);
        logger.warn(`Refresh token reuse detected; all sessions ended for user ${tokenRecord.userId}`, undefined, 'Auth');
        clearRefreshTokenCookie(res);
        return res.status(401).json({
          error: "For your security, you have been signed out on all devices. Please sign in again.",
          code: "SESSION_REVOKED"
        });
      }

      const user = await storage.getUser(tokenRecord.userId);
      if (!user) {
        clearRefreshTokenCookie(res);
        return res.status(401).json({ error: "User not found" });
      }

      if (user.isActive === false) {
        return res.status(403).json({ 
          error: "Your account has been suspended",
          code: "ACCOUNT_SUSPENDED"
        });
      }

      // #471 phase 4: a platform admin without two-step on gets no new access token (an older session, or
      // a user made admin after signing in). They sign in again and set up two-step.
      if (!(await twoStepAllowsRefresh(ctx, req, res, user))) {
        await credentials.invalidateRefreshToken(tokenRecord.id);
        clearRefreshTokenCookie(res);
        return res.status(401).json({
          error: "Please sign in again to finish two-step login.",
          code: "TWO_STEP_REQUIRED"
        });
      }

      // #471 phase 2: keep the company the refresh token is bound to, and refuse it once the
      // user is no longer a member of that company.
      const company = await resolveRefreshCompany(db, user, tokenRecord, credentials);
      if (!company.ok) {
        await credentials.invalidateRefreshToken(tokenRecord.id);
        clearRefreshTokenCookie(res);
        return res.status(401).json({
          error: "Your access to that company has ended. Please sign in again.",
          code: "COMPANY_ACCESS_ENDED"
        });
      }

      if (state === "active") {
        // The new token keeps the session's original expiry, so refreshing never extends a session.
        const next = createRefreshTokenData(user.id, req.headers['user-agent'], req.ip || req.socket.remoteAddress);
        const rotated = await credentials.rotateRefreshToken(tokenRecord.id, {
          userId: user.id,
          token: next.hashedToken,
          expiresAt: tokenRecord.expiresAt,
          userAgent: next.userAgent,
          ipAddress: next.ipAddress,
          companyId: company.companyId,
        }, now);
        // When another request replaced it first, that request set the newer cookie; answer like "concurrent".
        if (rotated) setRefreshTokenCookie(res, next.token, tokenRecord.expiresAt);
      }

      const newAccessToken = generateShortAccessToken(user.id, user.role, company.companyId);

      res.json({
        token: newAccessToken,
        expiresIn: AUTH_CONSTANTS.ACCESS_TOKEN_EXPIRY_MINUTES * 60,
      });
    } catch (error: any) {
      logger.error('Refresh token error', error, 'Auth');
      res.status(500).json({ error: "Token refresh failed" });
    }
  });

  // ============================================
  // LOGOUT ENDPOINT (Revoke Refresh Token)
  // ============================================

  router.post("/api/auth/logout", async (req: Request, res: Response) => {
    try {
      // Read refresh token from HttpOnly cookie
      const refreshToken = getRefreshTokenFromCookie(req);

      if (refreshToken) {
        const hashedToken = hashRefreshToken(refreshToken);
        await credentials.invalidateRefreshTokenByHash(hashedToken);
      }

      // Clear the refresh token cookie
      clearRefreshTokenCookie(res);

      res.json({ success: true, message: "Logged out successfully" });
    } catch (error: any) {
      logger.error('Logout error', error, 'Auth');
      res.status(500).json({ error: "Logout failed" });
    }
  });

  registerAuthAccountRoutes(router, ctx);
  registerAuthCompanyRoutes(router, ctx);
  registerTwoStepRoutes(router, ctx);

  return router;
}
