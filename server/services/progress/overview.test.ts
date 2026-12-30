import { expect, it } from 'vitest';
import {
  cableFilters,
  cableGroups,
  cableStages,
  siteDay,
  type ProgressQuery,
} from '../../../shared/progressReport.js';
import { cableProgress, type ProgressCable } from './cables.js';

const today = '2026-07-02';
const rows: ProgressCable[] = Array.from({ length: 103 }, (_, i) => ({
  id: String(i),
  number: i + 1,
  tag: 'same',
  revision: null,
  fromLocation: 'A',
  toLocation: 'B',
  mto: (['MV', 'LV', 'Control', 'Instrumentation', null] as const)[i % 5],
  pullDate: i % 3 ? today : null,
  connectedFrom: i % 2 ? today : null,
  connectedTo: i % 4 < 2 ? '2026-05-26' : null,
  tested: i % 7 === 0 ? '2026-05-27' : '2026-08-06',
  installLength: i % 5 ? null : 74,
  cancellationHint: i === 1,
  holdHint: i === 3,
})).reverse();

function report(query: Partial<ProgressQuery>) {
  return cableProgress('p', rows, { asOf: today, page: 1, ...query }, 'UTC', today);
}
function ids(query: Partial<ProgressQuery>) {
  const first = report(query).list!;
  const items = [...first.rows];
  for (let page = 2; page <= first.pages; page++)
    items.push(...report({ ...query, page }).list!.rows);
  const unique = new Set(items.map((row) => row.id));
  expect(unique.size).toBe(first.count);
  expect(items.length).toBe(first.count);
  return unique;
}
it('partitions every card and group into unique completed and remaining cables across pages', () => {
  const summary = report({});
  expect(summary.coverage).toBe('current');
  for (const group of [undefined, ...cableGroups]) {
    const counts = group ? summary.groups[group] : summary.total;
    for (const metric of cableStages) {
      const completed = ids({ metric, group, state: 'completed' });
      const remaining = ids({ metric, group, state: 'remaining' });
      expect(completed.size).toBe(counts[metric]);
      expect(remaining.size).toBe(counts.cables - counts[metric]);
      expect(new Set([...completed, ...remaining]).size).toBe(counts.cables);
    }
  }
  for (const filter of cableFilters) expect(ids({ filter }).size).toBe(summary.filters[filter]);
});
it('sorts by day then number, clips future dates and combines status and work filters', () => {
  const { list, coverage } = report({
    asOf: '2026-05-26',
    metric: 'connectedFrom',
    state: 'remaining',
    filter: 'onlyTo',
  });
  expect(coverage).toBe('incomplete');
  expect(list?.rows).toHaveLength(25);
  expect(list?.rows.slice(0, 3).map((r) => r.number)).toEqual([1, 2, 5]);
  expect(list?.rows[1].dates).toEqual({
    pulled: null,
    connectedFrom: null,
    connectedTo: '2026-05-26',
    bothEnds: null,
    tested: null,
  });
});
it('chooses the project calendar day around UTC midnight and summer time', () => {
  const now = new Date('2026-03-29T22:15:00Z');
  expect(siteDay('UTC', now)).toBe('2026-03-29');
  expect(siteDay('Europe/Copenhagen', now)).toBe('2026-03-30');
});
