import { describe, expect, it } from 'vitest';
import { compareOperations, manualRegister, pilotPeriods, type ManualRegister } from './pilot.js';
import { progressEnabled } from './rollout.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const second = '00000000-0000-4000-8000-000000000003';
const day = '2026-04-30';
const cable = { id, day, tag: '=WBB1', operation: 'pulled' as const, length: 74 };
const point = {
  id: second,
  tag: 'PT-101',
  operation: 'physical' as const,
  day,
  installer: 'Us',
  code: 'HP',
  pointId: id,
};
const register: ManualRegister = {
  projectId,
  kind: 'test',
  source: 'Independent fixture',
  timeZone: 'Europe/Copenhagen',
  daily: day,
  weekly: day,
  monthly: day,
  custom: { from: '2026-04-29', to: '2026-05-02' },
  operations: [point, cable],
};

describe('progress pilot', () => {
  it('enables valid projects by default and fails closed on malformed project lists', () => {
    expect(progressEnabled(projectId, '')).toBe(true);
    expect(progressEnabled(second, ' ')).toBe(true);
    expect(progressEnabled('bad', '')).toBe(false);
    for (const value of ['*', 'bad', projectId + ',bad', second])
      expect(progressEnabled(projectId, value)).toBe(false);
    expect(progressEnabled(projectId, second + ', ' + projectId)).toBe(true);
  });
  it('accepts completed periods only, including a full ISO week and a cross-month interval', () => {
    expect(pilotPeriods(register, '2026-05-03').map((p) => p.period)).toEqual([
      'daily',
      'weekly',
      'monthly',
      'custom',
    ]);
    expect(() => pilotPeriods(register, '2026-05-02')).toThrow('INCOMPLETE_PERIOD');
    expect(() =>
      pilotPeriods({ ...register, custom: { from: '2026-04-01', to: day } }, '2026-05-10'),
    ).toThrow('CUSTOM_MUST_CROSS_MONTH');
    expect(() =>
      pilotPeriods({ ...register, operations: [{ ...cable, day: '2026-05-11' }] }, '2026-05-12'),
    ).toThrow('OPERATION_OUTSIDE_PILOT');
    expect(
      manualRegister.safeParse({ ...register, operations: [{ ...point, pointId: undefined }] })
        .success,
    ).toBe(false);
    expect(
      manualRegister.safeParse({ ...register, operations: [{ ...cable, operation: 'bothEnds' }] })
        .success,
    ).toBe(false);
  });
  it('matches either ordering, flags duplicates, swapped identities, dates, lengths and ownership even with equal totals', () => {
    expect(compareOperations(register.operations, [cable, point])).toEqual([]);
    expect(compareOperations([cable, cable], [cable])).toMatchObject([{ reason: 'DUPLICATE' }]);
    expect(compareOperations([cable], [{ ...cable, id: second }])).toMatchObject([
      { reason: 'ONLY_MANUAL' },
      { reason: 'ONLY_WFC' },
    ]);
    for (const patch of [{ day: '2026-05-01' }, { tag: 'WBB2' }, { length: null }, { length: 76 }])
      expect(compareOperations([cable], [{ ...cable, ...patch }])).toMatchObject([
        { reason: 'MISMATCH', manual: [cable], wfc: [patch] },
      ]);
    for (const patch of [{ installer: 'Vendor' }, { code: 'LP' }])
      expect(compareOperations([point], [{ ...point, ...patch }])).toMatchObject([
        { reason: 'MISMATCH' },
      ]);
    expect(compareOperations([point], [{ ...point, pointId: second }])).toHaveLength(2);
  });
});
