/** Shared input and output shapes for a business service (#1407). */
import { z } from 'zod';
import { isServiceLabel } from './service-label.mjs';

const money = z.number().int().min(0).max(100000000);
export const serviceFields = z.object({
  name: z.string().refine(isServiceLabel, 'Invalid service name').transform(name => name.trim()),
  description: z.string().max(5000).nullable().optional(),
  pricingMode: z.enum(['fixed', 'hourly']),
  rateCents: money,
  currency: z.string().regex(/^[A-Z]{3}$/),
  durationMinutes: z.number().int().min(5).max(480),
  active: z.boolean().optional(),
}).strict();
export const serviceRecord = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  pricingMode: z.enum(['fixed', 'hourly']),
  rateCents: z.number().int(),
  currency: z.string(),
  durationMinutes: z.number().int(),
  active: z.boolean(),
  version: z.number().int(),
});
