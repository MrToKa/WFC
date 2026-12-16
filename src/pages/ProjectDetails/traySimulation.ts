import type { TrayComparison } from '@/api/trayDrawing';
import { moveIssues } from './trayMovePolicy';
import { scenarioLayout } from './trayScenarioLayout';
import { TRAY_DRAWING_ALGORITHM } from '../../../shared/trayDrawing';
import { capacity } from './engineeringView';

export type Move = { from: number; to: number; ids: string[] };

export function validateComparison(entries: TrayComparison[]) {
  const first = entries[0];
  const ids = new Set(entries.map((e) => e.drawing.data.tray.id));
  if (entries.length < 2 || entries.length > 3 || ids.size !== entries.length)
    throw Error('Choose two or three different trays.');
  const members = new Set<string>();
  const repeated = new Set<string>();
  for (const {
    drawing: { snapshot, data },
    routingRevision,
  } of entries) {
    if (
      snapshot.projectId !== first.drawing.snapshot.projectId ||
      data.tray.projectId !== snapshot.projectId ||
      snapshot.projectTrayId !== data.tray.id ||
      snapshot.drawingInputRevision !== first.drawing.snapshot.drawingInputRevision ||
      snapshot.catalogRevision !== first.drawing.snapshot.catalogRevision ||
      routingRevision !== first.routingRevision ||
      snapshot.drawingPolicyRevision !== first.drawing.snapshot.drawingPolicyRevision ||
      snapshot.layoutAlgorithmVersion !== TRAY_DRAWING_ALGORITHM
    )
      throw Error('Project or drawing revisions differ. Refresh the tray list before comparing.');
    const seen = new Set<string>();
    for (const cable of data.trayCables) {
      if (seen.has(cable.id) || cable.projectId !== snapshot.projectId)
        throw Error('Invalid cable membership. Refresh the tray list.');
      seen.add(cable.id);
      if (members.has(cable.id)) repeated.add(cable.id);
      members.add(cable.id);
    }
  }
  return repeated;
}

export function eligibility(entries: TrayComparison[], from: number, to: number, moves: Move[]) {
  const repeated = validateComparison(entries);
  const source = entries[from],
    target = entries[to];
  if (!source || !target || from === to)
    throw Error('Choose different source and destination trays.');
  const { snapshot } = target.drawing;
  const policy = {
    projectId: snapshot.projectId,
    catalogRevision: snapshot.catalogRevision,
    rules: snapshot.purposeKey
      ? [{ purposeKey: snapshot.purposeKey, allowedCategories: target.allowedPurposes }]
      : [],
  };
  const moved = new Set(moves.flatMap((m) => m.ids));
  const records = new Map(target.drawing.data.cables.map((c) => [c.id, c]));
  const issues = new Map<string, string[]>();
  for (const cable of source.drawing.data.trayCables) {
    const row = records.get(cable.id);
    const reasons = moveIssues(
      cable,
      source.drawing,
      target.drawing,
      row && { ...row, routingControl: source.controls[cable.id] },
      policy,
    );
    if (repeated.has(cable.id))
      reasons.push(
        'Already routed through multiple selected trays. Moving it would double count a shared route.',
      );
    if (moved.has(cable.id)) reasons.push('Already moved in this scenario.');
    if (reasons.length) issues.set(cable.id, reasons);
  }
  return issues;
}

export function simulate(entries: TrayComparison[], moves: Move[], maxRows?: number) {
  validateComparison(entries);
  const destinations = new Map<string, number>();
  const checked = new Map<string, Map<string, string[]>>();
  const sources = entries.map((e) => new Set(e.drawing.data.trayCables.map((c) => c.id)));
  for (const move of moves) {
    const key = move.from + '-' + move.to;
    const issues = checked.get(key) ?? eligibility(entries, move.from, move.to, []);
    checked.set(key, issues);
    const original = sources[move.from];
    if (!move.ids.length) throw Error('Select at least one cable.');
    for (const id of move.ids) {
      if (!original.has(id) || destinations.has(id))
        throw Error('A cable is missing or counted twice.');
      if (issues.has(id)) throw Error(issues.get(id)!.join(' '));
      destinations.set(id, move.to);
    }
  }
  return entries.map(({ drawing }, index) => {
    const { tray, project, cables, trayCables } = drawing.data;
    const saved = new Set(trayCables.map((c) => c.id));
    // Keep the server's canonical cable order and change only local membership.
    const members = cables.filter((c) =>
      destinations.has(c.id) ? destinations.get(c.id) === index : saved.has(c.id),
    );
    const expected =
      trayCables.filter((c) => !destinations.has(c.id)).length +
      [...destinations.values()].filter((i) => i === index).length;
    if (members.length !== expected)
      throw Error('Cable membership changed. Reload the comparison.');
    const result = scenarioLayout(drawing, members, maxRows);
    const m =
      tray.purpose?.trim().toLowerCase() === 'type a (pink color) for mv cables'
        ? null
        : result.measurement;
    const { minFreeSpacePercent, maxFreeSpacePercent } = project.cableLayout;
    const value = capacity(tray, m?.freeWidthPercent, m, minFreeSpacePercent, maxFreeSpacePercent);
    return { ...result, members, value };
  });
}
