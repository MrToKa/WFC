import { describe, expect, it } from 'vitest';
import { reportPeriod, periodBuckets, type PeriodInput } from '../../../shared/reportPeriod.js';
import { detailsQuery, reportQuery, type ReportQuery } from '../../../shared/cableReport.js';
import { siteDay } from '../../../shared/progressReport.js';
import { buildCableReport } from './report.js';
import type { ReportCable } from './reportData.js';

const today = '2026-12-26';
const period = (q: PeriodInput) => reportPeriod(q, today);
const custom = (from: string, to: string): PeriodInput => ({ period: 'custom', from, to });
const daily = (anchor: string): PeriodInput => ({ period: 'daily', anchor });

describe('report calendar', () => {
  it('uses ISO weeks across New Year and calendar days through leap days and DST', () => {
    const week = period({ period: 'weekly', anchor: '2026-01-01' });
    expect(week).toMatchObject({ from: '2025-12-29', to: '2026-01-04', opening: '2025-12-28' });
    expect(periodBuckets(week)).toHaveLength(7);
    const leap = period({ period: 'monthly', anchor: '2024-02-29' });
    expect(periodBuckets(leap).map((b) => b.to)).toEqual([
      '2024-02-04',
      '2024-02-11',
      '2024-02-18',
      '2024-02-25',
      '2024-02-29',
    ]);
    expect(periodBuckets(period({ ...custom('2026-03-28', '2026-03-30') }))).toHaveLength(3);
    expect(siteDay('Europe/Copenhagen', new Date('2026-03-29T22:30Z'))).toBe('2026-03-30');
    expect(
      periodBuckets(period({ ...custom('2026-01-31', '2026-03-03'), groupBy: 'month' })),
    ).toEqual([
      { from: '2026-01-31', to: '2026-01-31' },
      { from: '2026-02-01', to: '2026-02-28' },
      { from: '2026-03-01', to: '2026-03-03' },
    ]);
  });
  it('clips to the site day and navigates whole periods', () => {
    for (const mode of ['weekly', 'monthly'] as const) {
      const p = period({ period: mode, anchor: today });
      expect(p).toMatchObject({ to: today, next: null, clipped: true });
      expect(period(p.previous!).to).toBe(p.opening);
    }
    const p = period(custom('2026-05-30', '2026-06-02'));
    expect(p.next).toMatchObject({ from: '2026-06-03', to: '2026-06-06' });
    expect(p.previous).toMatchObject({ from: '2026-05-26', to: '2026-05-29' });
  });
  it('rejects invalid dates, future periods, reversed bounds and incompatible parameters', () => {
    expect(reportQuery.safeParse({ scope: 'cables', ...daily('2026-02-29') }).success).toBe(false);
    for (const input of [
      daily('2027-01-02'),
      custom('2026-07-01', '2026-06-30'),
      { ...daily(today), from: today },
      { ...daily(today), groupBy: 'week' },
    ] as PeriodInput[])
      expect(() => period(input)).toThrow();
  });
});
const first = { from: '2025-01-01', status: 'active', reason: 'R1', mto: 'LV' } as const;
const wbb: ReportCable = {
  id: 'wbb',
  number: 1,
  tag: '=H1=KF1=MAA1=XBC1=WBB1',
  typeId: null,
  typeName: null,
  revision: '01',
  fromLocation: 'PT',
  toLocation: 'JB',
  mto: 'LV',
  pullDate: '2026-01-13',
  installLength: 74,
  connectedTo: '2026-05-26',
  connectedFrom: '2026-07-02',
  tested: '2026-08-06',
  cancellationHint: false,
  holdHint: false,
  periods: [first],
};
function run(
  input: Omit<ReportQuery, 'scope'>,
  cables = [wbb],
  selection?: Record<string, unknown>,
  verifiedFrom: string | null = '2025-01-01',
) {
  const base = { scope: 'cables' as const, ...input };
  return buildCableReport(
    { verifiedFrom, cables },
    {
      projectId: 'p',
      timeZone: 'UTC',
      query: selection ? detailsQuery.parse({ ...base, ...selection }) : base,
      period: period(input),
    },
  );
}
describe('cable period facts', () => {
  it.each([
    ['2026-01-13', 1, 74, 0, 0, 0, 0],
    ['2026-05-26', 0, 0, 0, 1, 0, 0],
    ['2026-07-02', 0, 0, 1, 0, 1, 0],
    ['2026-08-06', 0, 0, 0, 0, 0, 1],
  ] as const)(
    'counts Aalborg WBB1 on %s',
    (day, pulled, pulledMetres, connectedFrom, connectedTo, bothEnds, tested) => {
      const { report } = run(daily(day));
      expect(report.totals.work).toMatchObject({
        pulled,
        pulledMetres,
        connectedFrom,
        connectedTo,
        bothEnds,
        tested,
      });
      expect(report.reconciled).toBe(true);
      expect(report.totals).toEqual(run(custom(day, day)).report.totals);
    },
  );
  it('counts two physical terminations, one derived milestone and no future test', () => {
    const range = custom('2026-05-26', '2026-07-02');
    const { report, details } = run(range, [wbb], { segment: 'work' });
    expect(report.totals).toMatchObject({
      opening: { pulled: 1, pulledMetres: 74 },
      work: { pulled: 0, bothEnds: 1, terminatedEnds: 2 },
      closing: { tested: 0 },
    });
    expect(details?.rows.map((r) => r.operation)).toEqual(['connectedTo', 'connectedFrom']);
    expect(details?.rows[0].dates.tested).toBeNull();
    expect(run(range, [wbb], { segment: 'remaining', metric: 'tested' }).details?.count).toBe(1);
    expect(report.breakdown).toHaveLength(38);
    expect(report.breakdown.at(-1)?.closing).toEqual(report.totals.closing);
  });
  it('matches custom for weekly and monthly bounds with zero days and separate weeks', () => {
    const cable = { ...wbb, connectedFrom: '2026-05-29', connectedTo: '2026-06-01' };
    for (const mode of ['weekly', 'monthly'] as const) {
      const { report } = run({ period: mode, anchor: '2026-05-29' }, [cable]);
      expect(report.totals.work).toMatchObject({ connectedFrom: 1, connectedTo: 0, bothEnds: 0 });
      expect(report.totals).toEqual(
        run(custom(report.period.from, report.period.to), [cable]).report.totals,
      );
      expect(run(report.period.next!, [cable]).report.totals.work).toMatchObject({
        connectedTo: 1,
        bothEnds: 1,
      });
    }
  });
  it('returns identical totals across all four modes when today starts a week and month', () => {
    const anchor = '2026-06-01';
    const totals = [
      daily(anchor),
      { period: 'weekly', anchor },
      { period: 'monthly', anchor },
      custom(anchor, anchor),
    ].map((input) => {
      const query = reportQuery.parse({ scope: 'cables', ...input });
      return buildCableReport(
        { verifiedFrom: first.from, cables: [wbb] },
        { query, projectId: 'p', timeZone: 'UTC', period: reportPeriod(query, anchor) },
      ).report.totals;
    });
    for (const total of totals) expect(total).toEqual(totals[0]);
  });
  it('counts each end on its own date and flags tests with missing connections and pulls without length', () => {
    const day = '2026-05-26';
    const incomplete = {
      ...wbb,
      connectedFrom: null,
      pullDate: day,
      tested: day,
      installLength: null,
    };
    const { report, details } = run(daily(day), [incomplete], { segment: 'issues' });
    expect(report.totals.work).toMatchObject({
      terminatedEnds: 1,
      bothEnds: 0,
      pulled: 1,
      pulledMetres: null,
      missingLengths: 1,
      tested: 1,
    });
    expect(details?.count).toBe(2);
    expect(run(daily(day), [{ ...wbb, connectedFrom: day }]).report.totals.work).toMatchObject({
      terminatedEnds: 2,
      bothEnds: 1,
    });
    expect(
      run(daily(day), [incomplete, { ...wbb, id: 'two', pullDate: day }]).report.totals.work
        .pulledMetres,
    ).toBe(74);
  });
  it('reconciles independent work and signed effects even after deletion, cancellation, reclassification or reinstatement', () => {
    const moved = { ...first, from: '2026-05-27', mto: 'MV' as const };
    const cancelled = { ...moved, from: '2026-05-29', status: 'cancelled' as const };
    const cable = { ...wbb, periods: [first, moved, cancelled] };
    const range = custom('2026-05-25', '2026-05-30');
    const { report, details } = run(range, [cable], { segment: 'changes', metric: 'connectedTo' });
    expect(report.reconciled).toBe(true);
    expect(report.totals).toMatchObject({
      opening: { pulled: 1 },
      work: { connectedTo: 1 },
      changes: { cables: -1, pulled: -1, pulledMetres: -74, connectedTo: -1 },
      closing: { cables: 0 },
      changeCount: 2,
    });
    expect(details?.rows).toMatchObject([{ day: '2026-05-29', quantity: -1 }]);
    expect(run({ ...range, mto: 'LV' }, [cable], { segment: 'work' }).details?.rows).toMatchObject([
      { inClosingScope: false, mto: 'LV' },
    ]);
    expect(run({ ...range, mto: 'MV' }, [cable]).report.totals).toMatchObject({
      added: 1,
      removed: 1,
      work: { connectedTo: 0 },
    });
    const resume = { ...first, from: '2026-07-03' };
    const later = run(custom('2026-07-02', '2026-07-03'), [
      { ...wbb, periods: [first, cancelled, resume] },
    ]).report;
    expect(later.totals).toMatchObject({
      work: { connectedFrom: 0, bothEnds: 0 },
      changes: { connectedFrom: 1, bothEnds: 1 },
    });
    expect(later.reconciled).toBe(true);
  });
  it('balances 25 pulls, 20 additions and five cancelled pulls, with complete drill-down sums', () => {
    const cables: ReportCable[] = Array.from({ length: 1020 }, (_, i) => ({
      ...wbb,
      id: String(i),
      number: i + 1,
      pullDate: i < 800 ? '2026-03-01' : i < 825 ? '2026-04-04' : null,
      connectedFrom: null,
      connectedTo: null,
      tested: null,
      periods:
        i < 5
          ? [first, { ...first, status: 'cancelled', from: '2026-04-05' }]
          : i < 1000
            ? [first]
            : [{ ...first, from: '2026-04-07' }],
    }));
    const range = custom('2026-04-01', '2026-04-07');
    const { report, details } = run(range, cables, { segment: 'changes', metric: 'pulled' });
    expect(report.reconciled).toBe(true);
    expect(report.totals).toMatchObject({
      opening: { cables: 1000, pulled: 800 },
      work: { pulled: 25 },
      changes: { pulled: -5 },
      closing: { cables: 1015, pulled: 820 },
      added: 20,
      removed: 5,
      completion: { pulled: { remaining: 195, scope: 1015, fraction: 820 / 1015 } },
    });
    expect(details?.count).toBe(5);
    expect(details?.rows.reduce((sum, r) => sum + (r.quantity ?? 0), 0)).toBe(-5);
    expect(run(range, cables, { segment: 'remaining', metric: 'pulled' }).details?.count).toBe(195);
  });
  it('takes scope first on a shared day and never uses an unexplained difference as a change', () => {
    const day = '2026-05-26';
    const c = {
      ...wbb,
      periods: [first, { ...first, from: day, status: 'removed' as const }],
      archived: true,
    };
    expect(run(daily(day), [c]).report.totals).toMatchObject({
      removed: 1,
      work: { connectedTo: 0 },
      changes: { connectedTo: 0, pulled: -1 },
    });
    const future = { ...wbb, periods: [{ ...first, from: '2026-06-02' }] };
    const { report } = run(custom('2026-05-01', '2026-05-31'), [future], undefined, '2026-05-15');
    expect(report).toMatchObject({
      reconciled: false,
      coverage: { opening: false, closing: true },
      totals: { removed: 0, changes: { cables: 0 }, closing: { cables: 0 } },
    });
    expect(report.breakdown.at(-1)?.closing).toEqual(report.totals.closing);
    expect(run(daily(day), [], undefined, null).report.coverage.closing).toBe(false);
  });
});

describe('weekly MTO', () => {
  const query = { period: 'weekly', anchor: '2026-08-10', layout: 'mto' } as const;
  const cable = {
    ...wbb,
    delivery: 'Supplier',
    designLength: 80,
    typeName: 'RE-2X',
    pullDate: '2026-08-10',
    connectedFrom: '2026-08-11',
    connectedTo: '2026-08-16',
    tested: null,
  };
  it('counts each end once, including Sunday, and groups by delivery, MTO and type', () => {
    const report = run(query, [
      cable,
      {
        ...cable,
        id: 'b',
        delivery: null,
        pullDate: '2026-08-09',
        connectedFrom: '2026-08-08',
        connectedTo: '2026-08-10',
      },
    ]).report.weeklyMto!;
    expect(report).toMatchObject({ week: 'CW33 · 2026', previous: 'CW32 · 2026' });
    expect(report.rows.filter((r) => r.level === 'type')).toHaveLength(4);
    expect(report.rows.filter((r) => r.level === 'total')).toMatchObject([
      { activity: 'Pulling', plan: 160, opening: 74, week: 74, closing: 148 },
      {
        activity: 'Connection',
        plan: 2,
        opening: 0.5,
        days: [0.5, 0.5, 0, 0, 0, 0, 0.5],
        week: 1.5,
        closing: 2,
      },
    ]);
  });
  it('moves accumulated quantities once, preserving work under the MTO effective on its date', () => {
    const moved = {
      ...cable,
      periods: [first, { ...first, from: '2026-08-12', mto: 'MV' as const }],
    };
    const report = run(query, [moved]).report.weeklyMto!;
    expect(report.rows.filter((r) => r.level === 'type')).toMatchObject([
      { mto: 'LV', plan: 0, week: 74, changes: -74, closing: 0 },
      { mto: 'MV', plan: 80, week: 0, changes: 74, closing: 74 },
      { mto: 'LV', week: 0.5, changes: -0.5, closing: 0 },
      { mto: 'MV', week: 0.5, changes: 0.5, closing: 1 },
    ]);
    expect(run({ ...query, mto: 'MV' }, [moved]).report.weeklyMto?.rows.at(-1)).toMatchObject({
      plan: 1,
      week: 0.5,
      changes: 0.5,
      closing: 1,
    });
  });
  it('distinguishes missing lengths from zero and leaves future days blank across New Year', () => {
    const range = { ...query, anchor: '2026-01-01', scope: 'cables' as const };
    const { report } = buildCableReport(
      {
        verifiedFrom: first.from,
        cables: [{ ...cable, designLength: null, installLength: null, pullDate: '2025-12-30' }],
      },
      {
        query: range,
        period: reportPeriod(range, '2026-01-01'),
        timeZone: 'Europe/Sofia',
        projectId: 'p',
      },
    );
    expect(report.weeklyMto).toMatchObject({ week: 'CW01 · 2026', previous: 'CW52 · 2025' });
    expect(report.weeklyMto?.rows[0]).toMatchObject({
      plan: null,
      week: null,
      days: [0, null, 0, 0, null, null, null],
      note: expect.stringContaining('Missing design'),
    });
  });
});
