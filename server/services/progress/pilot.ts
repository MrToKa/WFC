import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { progressDay } from '../../../shared/progressReport.js';
import { reportPeriod } from '../../../shared/reportPeriod.js';
import type { BothQuery } from '../../../shared/progressPreview.js';
import type { Preview } from './preview.js';

const uuid = z.string().uuid().toLowerCase();
const text = z
  .string()
  .min(1)
  .refine((v) => !!v.trim());
const common = z.object({ id: uuid, tag: text.nullable(), day: progressDay }).strict();
const operation = z.discriminatedUnion('operation', [
  common.extend({
    operation: z.literal('pulled'),
    length: z.number().nonnegative().finite().nullable(),
  }),
  common.extend({ operation: z.enum(['connectedFrom', 'connectedTo', 'tested']) }),
  common.extend({ operation: z.literal('members'), installer: text }),
  common.extend({ operation: z.literal('physical'), installer: text, pointId: uuid, code: text }),
]);
type Operation = z.infer<typeof operation>;

export const manualRegister = z
  .object({
    projectId: uuid,
    source: text,
    kind: z.enum(['test', 'site']),
    timeZone: text,
    daily: progressDay,
    weekly: progressDay,
    monthly: progressDay,
    custom: z.object({ from: progressDay, to: progressDay }).strict(),
    operations: z.array(operation),
  })
  .strict();
export type ManualRegister = z.infer<typeof manualRegister>;

export function pilotPeriods(input: ManualRegister, today: string) {
  if (input.custom.from.slice(0, 7) === input.custom.to.slice(0, 7))
    throw Error('CUSTOM_MUST_CROSS_MONTH');
  const queries: BothQuery[] = [
    { scope: 'both', period: 'daily', anchor: input.daily },
    { scope: 'both', period: 'weekly', anchor: input.weekly },
    { scope: 'both', period: 'monthly', anchor: input.monthly },
    { scope: 'both', period: 'custom', ...input.custom },
  ];
  const ranges = queries.map((q) => reportPeriod(q, today));
  if (ranges.some((p) => p.clipped)) throw Error('INCOMPLETE_PERIOD');
  if (input.operations.some((row) => !ranges.some((p) => row.day >= p.from && row.day <= p.to)))
    throw Error('OPERATION_OUTSIDE_PILOT');
  return queries;
}

// The same ID can have two independent ends. The same instrument can have
// multiple points with identical labels. Never join on tags or collapse duplicates.
function index(rows: Operation[]) {
  const map = new Map<string, Operation[]>();
  for (const row of rows) {
    const key = [row.operation, row.id, 'pointId' in row ? row.pointId : ''].join('/');
    const group = map.get(key);
    if (group) group.push(row);
    else map.set(key, [row]);
  }
  return map;
}
export function compareOperations(manual: Operation[], actual: Operation[]) {
  const expected = index(manual),
    observed = index(actual);
  const differences = [];
  for (const key of new Set([...expected.keys(), ...observed.keys()])) {
    const left = expected.get(key) ?? [],
      right = observed.get(key) ?? [];
    if (left.length === 1 && right.length === 1 && isDeepStrictEqual(left[0], right[0])) continue;
    const reason =
      left.length > 1 || right.length > 1
        ? 'DUPLICATE'
        : !left.length
          ? 'ONLY_WFC'
          : !right.length
            ? 'ONLY_MANUAL'
            : 'MISMATCH';
    differences.push({ reason, manual: left, wfc: right });
  }
  return differences;
}

export function physicalOperations(result: Preview) {
  if (!result.cableRows || !result.equipmentRows) throw Error('INCOMPLETE_REPORT');
  const rows: Operation[] = [];
  for (const { id, tag, day, operation: stage, installLength } of result.cableRows.activity) {
    if (stage === 'bothEnds') continue;
    rows.push(
      operation.parse({
        id,
        tag,
        day,
        operation: stage,
        ...(stage === 'pulled' && { length: installLength }),
      }),
    );
  }
  for (const { metric, day, members } of result.equipmentRows.activity) {
    if (metric !== 'physical' && metric !== 'members') continue;
    const { id, tag, installedBy, points } = members[0];
    const point = metric === 'physical' ? points[0] : undefined;
    rows.push(
      operation.parse({
        id,
        tag,
        day,
        operation: metric,
        installer: point?.installedBy ?? installedBy,
        ...(point && { pointId: point.id, code: point.code }),
      }),
    );
  }
  return rows;
}
