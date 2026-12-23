import { expect, it } from 'vitest';
import { aggregate, memberAt } from './equipmentDashboard.js';
import type { EquipmentItem, ProcessPoint } from '../../shared/equipment.js';
const hp: ProcessPoint = {
  id: 'h',
  code: 'HP',
  installedBy: 'Us',
  installedDate: '2026-04-04',
  effectiveFrom: '2026-04-01',
};
const first: EquipmentItem = {
  id: 'a',
  category: 'instruments',
  number: 1,
  projectId: 'p',
  tag: 'TE',
  orderNo: '01',
  supplierId: 'vendor',
  supplierName: 'Vendor',
  archived: false,
  version: 1,
  effectiveFrom: '2026-04-01',
  installedBy: 'Others',
  installedDate: '2026-04-05',
  process: { status: 'required', points: [hp] },
};
const version = (day: string, snapshot: EquipmentItem = first) => ({
  day,
  snapshot,
  assemblyId: null,
  assemblyCode: null,
});
it('rolls back later owner changes and removals and closes the archive period', () => {
  const v1 = version('2026-05-01');
  const v2 = version('2026-05-07', {
    ...first,
    effectiveFrom: '2026-05-06',
    installedBy: 'Us',
    process: {
      status: 'required',
      points: [
        { ...hp, installedBy: 'Others', effectiveFrom: '2026-05-04' },
        { ...hp, id: 'l', code: 'LP', effectiveFrom: '2026-05-05', installedDate: undefined },
      ],
    },
  });
  const v3 = version('2026-05-10', { ...v2.snapshot, process: { status: 'pending' } });
  const entries = [v1, v2, v3, version('2026-05-12', { ...v3.snapshot, archived: true })];
  expect(memberAt(entries, '2026-03-31')).toBeUndefined();
  expect(memberAt(entries, '2026-04-04')).toMatchObject({
    installedBy: 'Others',
    points: [{ installedBy: 'Us' }],
    reasons: ['HP connected without an installation date'],
  });
  expect(memberAt(entries, '2026-04-05')?.reasons).toEqual(['HP connected before installation']);
  expect(memberAt(entries, '2026-05-04')?.points).toMatchObject([{ installedBy: 'Others' }]);
  expect(memberAt(entries, '2026-05-05')?.points).toHaveLength(2);
  expect(memberAt(entries, '2026-05-06')?.installedBy).toBe('Us');
  expect(memberAt(entries, '2026-05-10')).toMatchObject({
    points: [],
    reasons: ['Process connection count unknown'],
  });
  expect(memberAt(entries, '2026-05-12')).toBeUndefined();
});
it('keeps outside installation separate from our process work, and counts one clarification per member', () => {
  const asOf = '2026-04-05';
  const a = memberAt([version(asOf)], asOf)!;
  const b = {
    ...a,
    id: 'b',
    installedBy: 'Us' as const,
    points: [],
    reasons: ['reason 1', 'reason 2'],
  };
  const members = [a, b].map((m) => ({ ...m, assemblyId: 'unit', assemblyCode: 'Set' }));
  const report = aggregate('p', { asOf, page: 1, metric: 'clarify' }, members);
  expect(report.total.installation).toEqual({ done: 1, total: 1 });
  expect(report.total.process).toEqual({ done: 1, total: 1 });
  expect(report.total.clarify.total).toBe(2);
  expect(report.list?.rows).toHaveLength(2);
  expect(aggregate('p', { asOf, page: 1 }, [a]).total.installation.total).toBe(0);
});
it('keeps full counts across filtered pages and exposes individual point IDs', () => {
  const asOf = '2026-04-05';
  const a = memberAt([version(asOf)], asOf)!;
  const members = Array.from({ length: 51 }, (_, i) => ({ ...a, id: String(i) }));
  const result = aggregate('p', { asOf, metric: 'points', page: 3, state: 'Complete' }, members);
  expect(result.list).toMatchObject({ pages: 3, count: 51, rows: [{ id: '50:h' }] });
  expect(result.total.points).toEqual({ done: 51, total: 51 });
});
it('replaces a corrected start date without reviving an obsolete scope', () => {
  const correction = version('2026-05-01', {
    ...first,
    effectiveFrom: '2026-04-03',
    process: { status: 'required', points: [{ ...hp, effectiveFrom: '2026-04-04' }] },
  });
  const entries = [version('2026-04-01'), correction];
  expect(memberAt(entries, '2026-04-02')).toBeUndefined();
  expect(memberAt(entries, '2026-04-03')?.points).toHaveLength(0);
  expect(memberAt(entries, '2026-04-04')?.points).toHaveLength(1);
});
