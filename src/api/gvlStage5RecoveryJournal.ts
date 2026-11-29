import { z } from 'zod';
import { policyUuidSchema, policyHashSchema } from '../../shared/pathfinderPurposePolicy';

const intentSchema = z.object({
  jobId: policyUuidSchema,
  requestSha256: policyHashSchema,
  cableIds: z.array(policyUuidSchema).min(1).max(10000),
}).strict().refine(intent => new Set(intent.cableIds).size === intent.cableIds.length);

type RecoveryIntent = z.infer<typeof intentSchema>;

/** The journal identifies one command. WFC remains the authority on whether it ran. */
export function recoveryJournal(scopeSha256: string) {
  const key = 'wfc.gvl244.recovery.v1.' + policyHashSchema.parse(scopeSha256);
  function read(): RecoveryIntent | null {
    const stored = localStorage.getItem(key);
    return stored === null ? null : intentSchema.parse(JSON.parse(stored));
  }
  function retain(intent: RecoveryIntent) {
    const encoded = JSON.stringify(intentSchema.parse(intent));
    const previous = read();
    if (previous && JSON.stringify(previous) !== encoded)
      throw new Error('Друга заявка за това възстановяване вече очаква проверка във WFC.');
    localStorage.setItem(key, encoded);
    if (localStorage.getItem(key) !== encoded)
      throw new Error('Идентификаторът за възстановяване не може да бъде съхранен.');
  }
  return {read, retain};
}
