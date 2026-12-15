import { z } from 'zod';

const count = z.number().int().nonnegative();
export const operationSummary = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  projectNumber: z.string(),
  scope: z.enum(['all', 'filtered', 'automatic']),
  status: z.enum(['waiting', 'preparing', 'queued', 'running', 'complete', 'failed', 'cancelled']),
  active: z.boolean(),
  cancelRequested: z.boolean(),
  failure: z.string().nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  prepared: count.nullable(),
  processed: count,
  total: count,
  calculated: count,
  saved: count,
  saving: count,
  review: count,
  blocked: count,
  unchanged: count,
  issueCount: count,
  hasAllItems: z.boolean(),
});
export type Operation = z.infer<typeof operationSummary>;
export const operationsResponse = z.object({
  jobs: z.array(operationSummary).max(12),
  activeCount: count,
  projectActiveCount: count,
});
export const issuePageSize = 25;
export const operationIssues = z.object({
  projectId: z.string().uuid(),
  jobId: z.string().uuid(),
  issues: z
    .array(
      z.object({
        id: z.string().uuid(),
        tag: z.string(),
        reason: z.string(),
        code: z.string().nullable(),
      }),
    )
    .max(issuePageSize),
  more: z.boolean(),
});
