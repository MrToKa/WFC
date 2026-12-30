import { describe, expect, it } from 'vitest';
import { equipmentDetailsQuery, equipmentReportQuery } from '../../../shared/equipmentReport.js';
import { dashboardMetrics } from '../../../shared/equipmentDashboard.js';
import { reportPeriod } from '../../../shared/reportPeriod.js';
import type { EquipmentItem, ProcessPoint } from '../../../shared/equipment.js';
import { aggregate } from '../equipmentDashboard.js';
import { historyMember, type ItemHistory } from './equipmentHistory.js';
import { buildEquipmentReport } from './equipment.js';

const start = '2026-04-01',
  mon = '2026-04-27',
  thu = '2026-04-30',
  fri = '2026-05-01',
  sat = '2026-05-02';
function item(id: string, extra: Partial<EquipmentItem> = {}): EquipmentItem {
  return {
    id,
    tag: id,
    category: 'instruments',
    number: id === 'TE' ? 1 : 2,
    projectId: 'p',
    orderNo: '01',
    supplierName: 'Vendor',
    installedBy: 'Us',
    effectiveFrom: start,
    version: 1,
    archived: false,
    ...extra,
  };
}
function history(snapshot: EquipmentItem, changes: ItemHistory['versions'] = []): ItemHistory {
  return { id: snapshot.id, versions: [{ day: start, snapshot }, ...changes], memberships: [] };
}
function point(code: string, installedBy: string, installedDate?: string): ProcessPoint {
  return { id: code, code, installedBy, installedDate, effectiveFrom: start };
}
function pair() {
  return [
    history(item('TE', { installedDate: mon })),
    history(item('TT', { installedDate: thu })),
  ].map((h) => ({ ...h, memberships: [{ id: 'pair', code: 'PAIR', from: mon, until: fri }] }));
}
const instrument = history(
  item('PT', {
    installedDate: mon,
    process: { status: 'required', points: [point('HP', '2JCP', thu), point('LP', 'Vendor', sat)] },
  }),
);
function run(items: ItemHistory[], from: string, to = from, options: Record<string, unknown> = {}) {
  const q = { scope: 'equipment', period: 'custom', from, to, ...options };
  const query = ('segment' in options ? equipmentDetailsQuery : equipmentReportQuery).parse(q);
  return buildEquipmentReport(items, {
    projectId: 'p',
    timeZone: 'Europe/Copenhagen',
    query,
    period: reportPeriod(query, '2026-06-30'),
  });
}
describe('Equipment period reports', () => {
  it('counts each installed member and credits one complete assignment on the last required day', () => {
    const items = pair();
    const partial = run(items, mon, mon, {
      segment: 'remaining',
      metric: 'installation',
      state: 'Partial',
    });
    expect(partial.report.totals).toMatchObject({
      opening: { installation: { total: 2 } },
      work: { members: 1, installation: 0 },
      scopeChanges: { installation: -1 },
      closing: { installation: { done: 0, total: 1, partial: 1 } },
    });
    expect(partial.details?.rows).toMatchObject([
      { assemblyCode: 'PAIR', work: { done: 1, total: 2 }, state: 'Partial' },
    ]);
    expect(partial.details?.rows[0].members[1].installedDate).toBeUndefined();
    const { report, details } = run(items, mon, thu, { segment: 'work', metric: 'installation' });
    expect(report.reconciled).toBe(true);
    expect(report.totals.work).toMatchObject({ members: 2, installation: 1 });
    expect(report.breakdown.map((b) => b.work.members)).toEqual([1, 0, 0, 1]);
    expect(report.breakdown.map((b) => b.closing.installation.done)).toEqual([0, 0, 0, 1]);
    expect(details?.rows).toMatchObject([{ id: 'pair', day: thu }]);
    expect(run(items, mon, thu, { segment: 'work' }).details?.rows.map((r) => r.id)).toEqual([
      'TE',
      'TT',
    ]);
  });
  it('records dissolution of an already complete pair as a signed scope effect', () => {
    const { report, details } = run(pair(), fri, fri, {
      segment: 'changes',
      metric: 'installation',
    });
    expect(report.totals).toMatchObject({
      work: { installation: 0, members: 0 },
      changes: { installation: 1 },
      closing: { installation: { done: 2, total: 2 } },
    });
    expect(details?.rows.reduce((n, r) => n + r.change!.done, 0)).toBe(1);
    expect(report.reconciled).toBe(true);
  });
  it('credits HP to our team and LP only as physical work on the later day', () => {
    const hp = run([instrument], thu);
    expect(hp.report.totals).toMatchObject({
      work: { process: 1, points: 1, physical: 1 },
      closing: { process: { done: 1, total: 1 }, physical: { done: 1, total: 2 } },
    });
    const { report, details } = run([instrument], sat, sat, { segment: 'work' });
    expect(report.totals.work).toMatchObject({ physical: 1, points: 0, process: 0 });
    expect(details?.rows).toMatchObject([
      { metric: 'physical', members: [{ points: [{ code: 'LP', installedBy: 'Vendor' }] }] },
    ]);
    expect(
      run([instrument], thu, sat, { installer: 'Others' }).report.totals.closing,
    ).toMatchObject({
      process: { total: 0 },
      points: { total: 0 },
      physical: { total: 1, done: 1 },
    });
    expect(run([instrument], thu, sat, { installer: 'Us' }).report.totals.work.physical).toBe(1);
  });
  it('replays assignment changes, point removal and archive on their effective days without new operations', () => {
    const original = item('PT', {
      installedDate: mon,
      process: { status: 'required', points: [point('HP', 'Us', mon)] },
    });
    const reassign = item('PT', {
      installedBy: 'Vendor',
      effectiveFrom: thu,
      installedDate: mon,
      process: {
        status: 'required',
        points: [{ ...point('HP', 'Others', mon), effectiveFrom: thu }],
      },
    });
    const removed = { ...reassign, process: { status: 'pending' as const } };
    const items = [
      history(original, [
        { day: fri, snapshot: reassign },
        { day: sat, snapshot: removed },
        { day: '2026-05-04', snapshot: { ...removed, archived: true } },
      ]),
    ];
    expect(run(items, thu).report.totals).toMatchObject({
      changes: { installation: -1, process: -1, points: -1, physical: 0 },
      work: { members: 0, physical: 0 },
    });
    expect(
      run(items, thu, thu, { segment: 'changes', metric: 'members' }).details?.rows[0].change,
    ).toMatchObject({ reason: 'Installer · Us → Vendor', done: 0, total: 0 });
    expect(
      run(items, thu, thu, { segment: 'changes', metric: 'physical' }).details?.rows[0].change,
    ).toMatchObject({ reason: 'Installer · Us → Others', done: 0, total: 0 });
    expect(run(items, sat).report.totals.changes.physical).toBe(-1);
    const { report, details } = run(items, mon, '2026-05-04', {
      segment: 'work',
      metric: 'members',
    });
    expect(details?.rows).toMatchObject([
      { day: mon, inClosingScope: false, members: [{ installedBy: 'Us' }] },
    ]);
    expect(report.totals.closing.members.total).toBe(0);
    expect(report.reconciled).toBe(true);
  });
  it('moves corrected work between periods and ignores changes to descriptions', () => {
    const before = item('TE', { installedDate: thu });
    const after = { ...before, installedDate: fri, tag: 'Updated' };
    const items = [
      history(before, [
        { day: '2026-06-01', snapshot: after },
        { day: '2026-06-02', snapshot: { ...after, description: 'red' } },
      ]),
    ];
    expect(run(items, thu).report.totals.work.members).toBe(0);
    expect(run(items, fri).report.totals.work.members).toBe(1);
    expect(run(items, '2026-06-01', '2026-06-02').report.totals).toMatchObject({
      changeCount: 0,
      work: { members: 0 },
    });
  });
  it('filters categories at the time of the operation, tracks historical work and matches every dashboard metric', () => {
    const panel = item('panel', { category: 'panels', installedDate: mon });
    const items = [
      ...pair(),
      instrument,
      history(panel, [{ day: fri, snapshot: { ...panel, category: 'buttons' } }]),
    ];
    const filtered = run(items, mon, sat, { category: 'panels' }).report;
    expect(filtered.totals).toMatchObject({
      work: { installation: 1 },
      changes: { installation: -1 },
      closing: { installation: { total: 0 } },
    });
    const { report } = run(items, mon, sat);
    for (const bucket of report.breakdown) {
      const members = items.flatMap((h) => historyMember(h, bucket.to) ?? []);
      const dashboard = aggregate('p', { asOf: bucket.to, page: 1 }, members);
      for (const metric of dashboardMetrics)
        expect(bucket.closing[metric]).toMatchObject(dashboard.total[metric]);
    }
    expect(report.totals.closing).toEqual(report.breakdown.at(-1)?.closing);
    expect(report.reconciled).toBe(true);
    expect(run(items, mon, thu, { segment: 'issues' }).details?.count).toBe(2);
  });
  it('matches daily, weekly and monthly reports to the same custom bounds and keeps empty projects empty', () => {
    for (const period of ['daily', 'weekly', 'monthly']) {
      const query = equipmentReportQuery.parse({ scope: 'equipment', period, anchor: thu });
      const bounds = reportPeriod(query, '2026-06-30');
      const items = [...pair(), instrument];
      const { report } = buildEquipmentReport(items, {
        projectId: 'p',
        timeZone: 'UTC',
        query,
        period: bounds,
      });
      expect(report.totals).toEqual(run(items, bounds.from, bounds.to).report.totals);
    }
    const empty = run([], mon, thu).report;
    expect(empty.totals.closing.physical).toEqual({ done: 0, total: 0, partial: 0 });
    expect(empty.breakdown).toHaveLength(4);
  });
  it('applies new point responsibility on the day of work before counting the point', () => {
    const first = item('P', {
      process: { status: 'required', points: [point('LP', 'Others', thu)] },
    });
    const next = item('P', {
      process: { status: 'required', points: [{ ...point('LP', 'Us', thu), effectiveFrom: thu }] },
    });
    const { report } = run([history(first, [{ day: sat, snapshot: next }])], thu);
    expect(report.totals.work).toMatchObject({ points: 1, physical: 1, process: 1 });
    expect(report.totals.changes.points).toBe(0);
    expect(report.reconciled).toBe(true);
  });
  it('tracks separate members of a partial assembly before crediting the last point', () => {
    const items = pair().map((h, i) => ({
      ...h,
      versions: [
        {
          day: start,
          snapshot: item(h.id, {
            process: { status: 'required', points: [point('A', 'Us', i ? thu : mon)] },
          }),
        },
      ],
    }));
    const { report } = run(items, mon, thu);
    expect(report.totals.work).toMatchObject({ physical: 2, points: 2, process: 1 });
    expect(report.breakdown[0].closing.process.partial).toBe(1);
    expect(
      run(items, mon, thu, { segment: 'closing', metric: 'process', bucket: mon }).details?.rows,
    ).toMatchObject([{ state: 'Partial', work: { done: 1, total: 2 } }]);
  });
});

it('keeps regrouping out of weekly work and leaves future days blank', () => {
  const query = equipmentReportQuery.parse({
    scope: 'equipment',
    period: 'weekly',
    layout: 'mto',
    anchor: thu,
  });
  const { report } = buildEquipmentReport(pair(), {
    projectId: 'p',
    timeZone: 'Europe/Sofia',
    query,
    period: reportPeriod(query, fri),
  });
  expect(
    report.weekly?.rows.find((r) => r.category === 'instruments' && r.metric === 'installation'),
  ).toMatchObject({
    plan: 2,
    opening: 0,
    days: [0, 0, 0, 1, 0, null, null],
    week: 1,
    changes: 1,
    closing: 2,
  });
  expect(
    report.weekly?.rows.find((r) => r.category === 'total' && r.metric === 'members'),
  ).toMatchObject({ days: [1, 0, 0, 1, 0, null, null], week: 2, changes: 0 });
});
