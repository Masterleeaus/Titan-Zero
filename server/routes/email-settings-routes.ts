import type { CaughtError } from './common';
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
import { Router, Response } from 'express';
import { storage } from '../storage';
import { checkAdminOrTeamMember, requireAdminPermission, AdminRequest } from '../middleware/admin-auth';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import { emailService } from '../services/email-service';
import { logger } from '../utils/logger.ts';

const router = Router();

router.use(checkAdminOrTeamMember);

const DEFAULT_EMAIL_SETTINGS = [
  {
    eventType: 'welcomeEmail',
    displayName: 'Welcome Email',
    description: 'Sent when new user signs up',
    isEnabled: true,
    category: 'authentication',
  },
  {
    eventType: 'purchaseConfirmation',
    displayName: 'Purchase Confirmation',
    description: 'Sent after successful payment',
    isEnabled: true,
    category: 'billing',
  },
  {
    eventType: 'lowCredits',
    displayName: 'Low Credits Alert',
    description: 'Sent when credits fall below threshold',
    isEnabled: true,
    category: 'billing',
  },
  {
    eventType: 'campaignCompleted',
    displayName: 'Campaign Completed',
    description: 'Sent when campaign finishes',
    isEnabled: true,
    category: 'campaigns',
  },
  {
    eventType: 'renewalReminder',
    displayName: 'Renewal Reminder',
    description: 'Sent before subscription renewal',
    isEnabled: true,
    category: 'billing',
  },
  {
    eventType: 'paymentFailed',
    displayName: 'Payment Failed',
    description: 'Sent when payment fails',
    isEnabled: true,
    category: 'billing',
  },
  {
    eventType: 'accountSuspended',
    displayName: 'Account Suspended',
    description: 'Sent when account is suspended',
    isEnabled: true,
    category: 'account',
  },
  {
    eventType: 'accountReactivated',
    displayName: 'Account Reactivated',
    description: 'Sent when account is reactivated',
    isEnabled: true,
    category: 'account',
  },
  {
    eventType: 'membershipUpgrade',
    displayName: 'Membership Upgrade',
    description: 'Sent when user upgrades their plan',
    isEnabled: true,
    category: 'billing',
  },
  {
    eventType: 'phoneNumberBilling',
    displayName: 'Phone Number Billing',
    description: 'Sent for monthly phone number billing',
    isEnabled: true,
    category: 'billing',
  },
];

async function initializeDefaultSettings(): Promise<void> {
  const existingSettings = await storage.getAllEmailNotificationSettings();
  
  if (existingSettings.length === 0) {
    for (const setting of DEFAULT_EMAIL_SETTINGS) {
      await storage.createEmailNotificationSetting(setting);
    }
  } else {
    const existingEventTypes = new Set(existingSettings.map(s => s.eventType));
    for (const setting of DEFAULT_EMAIL_SETTINGS) {
      if (!existingEventTypes.has(setting.eventType)) {
        await storage.createEmailNotificationSetting(setting);
      }
    }
  }
}

async function checkSmtpConfiguration() {
  // Report the configuration actually mounted by the service, never a mixture of database and environment fields.
  return emailService.getSmtpStatus();
}

router.get('/', requireAdminPermission('communications', 'email_settings', 'read'), async (req: AdminRequest, res: Response) => {
  try {
    await initializeDefaultSettings();
    
    const settings = await storage.getAllEmailNotificationSettings();
    const smtpStatus = await checkSmtpConfiguration();
    
    res.json({
      settings,
      smtpConfigured: smtpStatus.configured,
      smtpStatus: {
        configured: smtpStatus.configured,
        source: smtpStatus.source,
        host: smtpStatus.host,
        port: smtpStatus.port,
        user: smtpStatus.user,
        hasPassword: smtpStatus.hasPassword,
        missingFields: smtpStatus.missingFields,
      },
    });
  } catch (error: unknown) {
    logger.error('Error fetching email notification settings:', error);
    
    let errorMessage = 'Failed to fetch email notification settings';
    let errorCode = 'EMAIL_SETTINGS_ERROR';
    
    if ((error as CaughtError).code === 'ECONNREFUSED' || (error as CaughtError).code === 'ETIMEDOUT') {
      errorMessage = 'Database connection failed. Please check database configuration.';
      errorCode = 'DATABASE_CONNECTION_ERROR';
    } else if ((error as CaughtError).message?.includes('relation') && (error as CaughtError).message?.includes('does not exist')) {
      errorMessage = 'Database tables not found. Please run database migrations.';
      errorCode = 'DATABASE_MIGRATION_REQUIRED';
    } else if ((error as CaughtError).message) {
      errorMessage = `Email settings error: ${(error as CaughtError).message}`;
    }
    
    res.status(500).json({ 
      error: errorMessage,
      code: errorCode,
      details: process.env.NODE_ENV === 'development' ? (error as CaughtError).message : undefined
    });
  }
});

router.post('/test-smtp', requireAdminPermission('communications', 'email_settings', 'update'), async (req: AdminRequest, res: Response) => {
  try {
    // Check if email service is enabled (configured via env vars or database)
    if (!emailService.isEnabled()) {
      const smtpStatus = await checkSmtpConfiguration();
      return res.json({
        success: false,
        error: smtpStatus.configured 
          ? 'Email service not initialized. Try reinitializing after saving SMTP settings.'
          : `SMTP not fully configured. Missing: ${smtpStatus.missingFields.join(', ')}`,
        missingFields: smtpStatus.missingFields,
      });
    }

    const smtpStatus = await checkSmtpConfiguration();
    
    try {
      // Use the email service's verifyConnection method for consistency
      const verified = await emailService.verifyConnection();
      
      if (verified) {
        res.json({
          success: true,
          message: 'SMTP connection verified. This does not confirm inbox delivery.',
          host: smtpStatus.host,
          port: smtpStatus.port,
        });
      } else {
        res.json({
          success: false,
          error: 'SMTP verification failed. Check your credentials.',
          host: smtpStatus.host,
          port: smtpStatus.port,
        });
      }
    } catch (verifyError: unknown) {
      logger.warn('[SMTP Test] Verification failed');
      res.json({
        success: false,
        error: 'SMTP verification failed',
        host: smtpStatus.host,
        port: smtpStatus.port,
      });
    }
  } catch (error: unknown) {
    logger.warn('[SMTP Test] Error');
    res.status(500).json({
      success: false,
      error: 'Failed to test SMTP connection',
    });
  }
});

router.put('/:eventType', requireAdminPermission('communications', 'email_settings', 'update'), async (req: AdminRequest, res: Response) => {
  try {
    const { eventType } = req.params;
    
    const updateSchema = z.object({
      isEnabled: z.boolean(),
    });
    
    const { isEnabled } = updateSchema.parse(req.body);
    
    const existingSetting = await storage.getEmailNotificationSetting(eventType);
    if (!existingSetting) {
      return res.status(404).json({ error: 'Email notification setting not found' });
    }
    
    await storage.updateEmailNotificationSetting(eventType, {
      isEnabled,
      updatedBy: req.userId,
    });
    
    const updatedSetting = await storage.getEmailNotificationSetting(eventType);
    
    res.json({
      success: true,
      setting: updatedSetting,
    });
  } catch (error) {
    logger.error('Error updating email notification setting:', error);
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid request data', details: (error as CaughtError).issues });
    }
    res.status(500).json({ error: 'Failed to update email notification setting' });
  }
});

router.put('/', requireAdminPermission('communications', 'email_settings', 'update'), async (req: AdminRequest, res: Response) => {
  try {
    const bulkUpdateSchema = z.object({
      settings: z.array(z.object({
        eventType: z.string(),
        isEnabled: z.boolean(),
      })),
    });
    
    const { settings } = bulkUpdateSchema.parse(req.body);
    
    const results = [];
    for (const { eventType, isEnabled } of settings) {
      const existingSetting = await storage.getEmailNotificationSetting(eventType);
      if (existingSetting) {
        await storage.updateEmailNotificationSetting(eventType, {
          isEnabled,
          updatedBy: req.userId,
        });
        results.push({ eventType, success: true });
      } else {
        results.push({ eventType, success: false, error: 'Not found' });
      }
    }
    
    const allSettings = await storage.getAllEmailNotificationSettings();
    
    res.json({
      success: true,
      results,
      settings: allSettings,
    });
  } catch (error) {
    logger.error('Error bulk updating email notification settings:', error);
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid request data', details: (error as CaughtError).issues });
    }
    res.status(500).json({ error: 'Failed to update email notification settings' });
  }
});

router.post('/save-smtp', requireAdminPermission('communications', 'email_settings', 'update'), async (req: AdminRequest, res: Response) => {
  try {
    const smtpSchema = z.object({
      host: z.string().min(1),
      port: z.number().int().positive(),
      username: z.string().min(1),
      password: z.string().min(1),
      fromEmail: z.string().email().optional(),
      fromName: z.string().optional(),
    });
    
    const { host, port, username, password, fromEmail, fromName } = smtpSchema.parse(req.body);
    
    await storage.updateGlobalSetting('smtp_host', host);
    await storage.updateGlobalSetting('smtp_port', port);
    await storage.updateGlobalSetting('smtp_username', username);
    await storage.updateGlobalSetting('smtp_password', password);
    if (fromEmail) {
      await storage.updateGlobalSetting('smtp_from_email', fromEmail);
    }
    if (fromName) {
      await storage.updateGlobalSetting('smtp_from_name', fromName);
    }
    
    const reinitialized = await emailService.reinitializeFromDatabase();
    
    res.json({
      success: true,
      reinitialized,
      message: reinitialized 
        ? 'SMTP settings saved and email service reinitialized' 
        : 'SMTP settings saved but email service could not reinitialize',
    });
  } catch (error) {
    logger.warn('Error saving SMTP settings');
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid SMTP settings', details: (error as CaughtError).issues });
    }
    res.status(500).json({ error: 'Failed to save SMTP settings' });
  }
});

router.post('/reinitialize', requireAdminPermission('communications', 'email_settings', 'update'), async (req: AdminRequest, res: Response) => {
  try {
    const reinitialized = await emailService.reinitializeFromDatabase();
    
    res.json({
      success: reinitialized,
      message: reinitialized 
        ? 'Email service reinitialized using the active SMTP configuration'
        : 'Could not reinitialize - check database or environment SMTP settings',
    });
  } catch (error) {
    logger.warn('Error reinitializing email service');
    res.status(500).json({ error: 'Failed to reinitialize email service' });
  }
});

export default router;
