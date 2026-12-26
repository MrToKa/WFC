import { describe, expect, it } from 'vitest';
import { cableBaseline, cableMilestones, type BaselineCable } from './cables.js';

const empty: BaselineCable = {
  mto: null,
  pullDate: null,
  connectedFrom: null,
  connectedTo: null,
  tested: null,
  installLength: null,
  cancellationHint: false,
  holdHint: false,
};

describe('Aalborg Electrical Cable List #1 (WBB1)', () => {
  const cable = {
    ...empty,
    mto: 'LV' as const,
    designLength: 76,
    installLength: 74,
    pullDate: '2026-01-13',
    connectedTo: '2026-05-26',
    connectedFrom: '2026-07-02',
    tested: '2026-08-06',
  };
  it('attributes completion to the second connection, with two physical ends', () => {
    expect(cableMilestones(cable)).toEqual({
      pulled: '2026-01-13',
      connectedTo: '2026-05-26',
      connectedFrom: '2026-07-02',
      bothEnds: '2026-07-02',
      tested: '2026-08-06',
    });
  });
  it.each([
    ['2026-01-12', 0, 0, 0, 0, 0],
    ['2026-01-13', 1, 0, 0, 0, 0],
    ['2026-05-26', 1, 0, 1, 0, 0],
    ['2026-07-02', 1, 1, 1, 1, 0],
    ['2026-08-06', 1, 1, 1, 1, 1],
  ] as const)(
    'counts confirmed facts through %s',
    (day, pulled, connectedFrom, connectedTo, bothEnds, tested) => {
      const result = cableBaseline([cable], day);
      expect(result.total).toEqual({
        cables: 1,
        pulled,
        connectedFrom,
        connectedTo,
        bothEnds,
        tested,
      });
      expect(result.pulledMetres).toBe(pulled ? 74 : null);
    },
  );
});

it.each([
  ['2026-01-02', '2026-01-05', '2026-01-05'],
  ['2026-01-02', '2026-01-02', '2026-01-02'],
  [null, '2026-01-02', null],
  ['2026-01-02', null, null],
] as const)('derives both ends from %s and %s', (connectedFrom, connectedTo, day) => {
  expect(cableMilestones({ ...empty, connectedFrom, connectedTo }).bothEnds).toBe(day);
});

it('keeps test, length and text hints independent of missing or future work', () => {
  const result = cableBaseline(
    [
      {
        ...empty,
        tested: '2024-02-29',
        connectedFrom: '2024-03-01',
        installLength: 99,
        holdHint: true,
      },
      { ...empty, mto: 'MV', pullDate: '2024-02-29', cancellationHint: true },
    ],
    '2024-02-29',
  );
  expect(result).toMatchObject({
    total: { cables: 2, pulled: 1, connectedFrom: 0, connectedTo: 0, bothEnds: 0, tested: 1 },
    byMto: { Unclassified: { tested: 1 }, MV: { pulled: 1 } },
    earliestWork: '2024-02-29',
    future: { connectedFrom: 1 },
    missing: { pullDate: 1, connectedFrom: 1, connectedTo: 2, tested: 1 },
    review: { holdHint: 1, cancellationHint: 1, testBeforeBothEnds: 1, pulledWithoutLength: 1 },
    pulledMetres: null,
  });
});

it('distinguishes known zero from unknown length and ignores unpulled lengths', () => {
  const pulled = { ...empty, pullDate: '2026-01-01' };
  const result = cableBaseline(
    [pulled, { ...pulled, installLength: 0 }, { ...empty, installLength: 10 }],
    '2026-01-01',
  );
  expect(result.pulledMetres).toBe(0);
  expect(result.review.pulledWithoutLength).toBe(1);
});

it('reconciles all five MTO buckets with the proposed reporting groups', () => {
  const day = '2026-01-01';
  const { total, byMto, byGroup } = cableBaseline(
    [
      { ...empty, mto: 'LV', pullDate: day },
      { ...empty, mto: 'MV' },
      { ...empty, mto: 'Control', pullDate: day },
      { ...empty, mto: 'Instrumentation' },
      empty,
    ],
    day,
  );
  expect(total).toMatchObject({ cables: 5, pulled: 2 });
  expect(byMto.MV.pulled).toBe(0);
  expect(byMto.LV.pulled).toBe(1);
  expect(byGroup).toMatchObject({
    Electrical: { cables: 2, pulled: 1 },
    Control: { cables: 1, pulled: 1 },
    Instrument: { cables: 1, pulled: 0 },
    Unclassified: { cables: 1, pulled: 0 },
  });
});
