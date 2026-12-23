import { expect, it } from 'vitest';
import { type EquipmentItem, type Process, parseEquipmentInput } from './equipment';
import { installationProgress, planAssembly, processProgress } from './equipmentProgress';

const base: EquipmentItem = {
  category: 'instruments',
  projectId: 'p',
  id: 'te',
  tag: 'PT01',
  element: 'TE',
  supplierId: '00000000-0000-4000-8000-000000000001',
  supplierName: 'Vendor',
  number: 1,
  version: 1,
  archived: false,
  installedBy: 'Us',
  installedDate: '2026-04-29',
  orderNo: '001',
};
const pair = [base, { ...base, id: 'tt', element: 'TT', number: 2, installedDate: '2026-04-30' }];
it('counts TE and TT once at the last in-scope date', () => {
  const { after } = planAssembly(pair, 'ASM-01', ['te', 'tt']);
  expect(installationProgress(pair).total).toBe(2);
  expect(installationProgress(after, '2026-04-29')).toEqual({ done: 0, total: 1, date: undefined });
  expect(installationProgress(after, '2026-04-30')).toEqual({
    done: 1,
    total: 1,
    date: '2026-04-30',
  });
  expect(installationProgress([after[0], { ...after[1], installedBy: 'Others' }]).date).toBe(
    '2026-04-29',
  );
  expect(installationProgress(after.map((i) => ({ ...i, installedBy: 'Others' }))).total).toBe(0);
});
it('keeps HP and LP independent of installation and recomputes when a date is cleared', () => {
  const process: Process = {
    status: 'required',
    points: [
      { id: 'hp', code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' },
      { id: 'lp', code: 'LP', installedBy: 'Others', installedDate: '2026-05-02' },
    ],
  };
  expect(processProgress(process, '2026-04-30')).toEqual({
    physical: { done: 1, total: 2, date: undefined },
    ours: { done: 1, total: 1, date: '2026-04-30' },
  });
  expect(processProgress(process, '2026-05-02').physical.date).toBe('2026-05-02');
  delete process.points[0].installedDate;
  expect(processProgress(process).physical.date).toBeUndefined();
});
it('rejects invalid calendar dates, a missing reason, and points outside Instruments', () => {
  expect(() => parseEquipmentInput({ ...base, installedDate: '2026-02-29' })).toThrow();
  expect(() => parseEquipmentInput({ ...base, process: { status: 'na', reason: ' ' } })).toThrow();
  expect(() =>
    parseEquipmentInput({ ...base, category: 'panels', process: { status: 'pending' } }),
  ).toThrow();
});
