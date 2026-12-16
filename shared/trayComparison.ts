import { z } from 'zod';
import { policyRevisionSchema, policyUuidSchema } from './pathfinderPurposePolicy.js';
import { cableRoutingControlSchema } from './cableRoutingControl.js';
import { cablePurposesSchema } from './routingCablePurposes.js';

// The drawing is independently verified (identity, content, settings and input hashes).
export const comparisonEnvelope = z
  .object({
    drawing: z.unknown(),
    routingRevision: policyRevisionSchema,
    allowedPurposes: cablePurposesSchema,
    controls: z.record(policyUuidSchema, cableRoutingControlSchema),
  })
  .strict();
