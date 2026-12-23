import type { Request, Response } from 'express';
import { generateOtpCode, hashOtpCode } from './otp-codes.ts';
import { logger } from '../utils/logger';

type ResetDependencies = {
  getUser: (email: string) => Promise<{ name?: string | null } | null | undefined>;
  getExpiryMinutes: () => Promise<unknown>;
  countOtpsSince: (email: string, since: Date) => Promise<number>;
  createOtp: (input: { email: string; otpCode: string; expiresAt: Date }) => Promise<void>;
  send: (email: string, otp: string, name: string | undefined, expiryMinutes: number) => Promise<{ success: boolean }>;
};

export function createPasswordResetRequestHandler(deps: ResetDependencies) {
  return async (req: Request, res: Response) => {
    const acknowledgement = { success: true, message: 'If an account exists and reset email is available, check your inbox for a verification code. If no code arrives, contact your administrator.' };
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { email } = req.body;
      if (typeof email !== 'string' || !email.trim()) return res.status(400).json({ error: 'Email is required' });
      const existingUser = await deps.getUser(email);
      if (!existingUser) return res.json(acknowledgement);
      const expirySetting = await deps.getExpiryMinutes();
      const expiryMinutes = typeof expirySetting === 'number' && Number.isFinite(expirySetting) && expirySetting > 0 ? expirySetting : 5;
      const cutoffTime = new Date(Date.now() - expiryMinutes * 60 * 1000);
      // Account-specific rate limiting must not reveal whether an account exists.
      if (await deps.countOtpsSince(email, cutoffTime) >= 3) return res.json(acknowledgement);
      const otpCode = generateOtpCode();
      await deps.createOtp({ email, otpCode: hashOtpCode(email, otpCode), expiresAt: new Date(Date.now() + expiryMinutes * 60 * 1000) });
      const delivery = await deps.send(email, otpCode, existingUser.name ?? undefined, expiryMinutes);
      if (delivery.success) logger.info('Password reset email accepted by SMTP relay', undefined, 'Auth');
      else logger.warn('Password reset email not accepted; check SMTP configuration and relay', undefined, 'Auth');
      return res.json(acknowledgement);
    } catch {
      // Missing account, throttled account, and delivery/storage failure share a public response.
      logger.warn('Password reset request could not be processed', undefined, 'Auth');
      return res.json(acknowledgement);
    }
  };
}
