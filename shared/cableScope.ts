import { z } from 'zod';
import { progressDay } from './progressReport.js';

export const scopeStatuses = ['active', 'onHold', 'cancelled'] as const;
export type ScopeStatus = (typeof scopeStatuses)[number];
export const scopeChange = z
  .object({
    status: z.enum(scopeStatuses),
    effectiveOn: progressDay,
    reason: z.string().trim().min(1).max(500),
    expectedEvent: z.string().regex(/^[0-9]+$/),
  })
  .strict();

export type CableScope = {
  projectId: string;
  cableId: string;
  today: string;
  timeZone: string;
  status: ScopeStatus;
  eventId: string;
  effectiveOn: string | null;
  reason: string | null;
};
