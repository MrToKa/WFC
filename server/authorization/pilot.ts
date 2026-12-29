import { z } from 'zod';
import { pilotFields } from '../../shared/cablePilot.js';
import { canProject } from './policy.js';

const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const utc = z
  .string()
  .datetime()
  .transform((value) => Date.parse(value));
const unique = (values: string[]) => new Set(values).size === values.length;
const access = z
  .object({
    team: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
    audience: z.string().regex(/^[a-f0-9]{64}$/),
    bindings: z
      .array(z.object({ subject: z.string().uuid(), userId: id }).strict())
      .nonempty()
      .refine(
        (rows) =>
          unique(rows.map((row) => row.subject.toLowerCase())) &&
          unique(rows.map((row) => row.userId)),
      ),
  })
  .strict();
export type AccessSettings = z.infer<typeof access>;

const entra = z
  .object({
    mode: z.literal('entra'),
    access,
    tenantId: id,
    clientId: id,
    groupId: id,
    authContext: z.string().regex(/^c[1-9][0-9]?$/),
    origin: z
      .string()
      .url()
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.protocol === 'https:' &&
            url.origin === value &&
            !url.port &&
            url.hostname.includes('.') &&
            url.hostname.length <= 253 &&
            url.hostname
              .split('.')
              .every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
            !/^[0-9.]+$/.test(url.hostname)
          );
        } catch {
          return false;
        }
      }),
  })
  .strict();
export type EntraSettings = z.infer<typeof entra>;

const schema = z
  .object({
    authentication: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('local-test') }).strict(),
      entra,
    ]),
    projectId: id,
    userIds: z.array(id).nonempty().refine(unique),
    startsAt: utc,
    endsAt: utc,
    fields: z
      .array(z.enum(pilotFields))
      .nonempty()
      .refine(unique)
      .refine((values) => values.includes('cableId')),
  })
  .strict()
  .refine((value) => value.startsAt < value.endsAt)
  .refine(
    ({ authentication, userIds }) =>
      authentication.mode === 'local-test' ||
      (authentication.access.bindings.length === userIds.length &&
        authentication.access.bindings.every((row) => userIds.includes(row.userId))),
  );
export type PilotConfig = z.infer<typeof schema>;

export function parsePilot(raw: string | undefined): PilotConfig {
  try {
    return schema.parse(JSON.parse(raw ?? ''));
  } catch {
    // Do not log account IDs or configuration values on startup errors.
    throw new Error('Missing or invalid WFC_CABLE_PILOT');
  }
}

// The SQL snapshot also checks current role, admin flag and exclusive assignment.
// This restriction can narrow, but cannot extend, the ordinary Basic permission.
export function permitsPilot(config: PilotConfig, userId: string, projectId: string, now: number) {
  return (
    config.startsAt <= now &&
    now < config.endsAt &&
    config.projectId === projectId &&
    config.userIds.includes(userId) &&
    canProject({ role: 'basic', projectId, assigned: true }, 'cables.read')
  );
}
