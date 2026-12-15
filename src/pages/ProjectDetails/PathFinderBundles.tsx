import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Caption1, Field } from '@fluentui/react-components';
import { CableEndpointApiError, fetchCableEndpointContext } from '@/api/pathfinderCableEndpoints';
import { fetchHistoricalSavedPath } from '@/api/pathfinderCableWorkflow';
import type { PathFinderCable, PathFinderState } from '@/api/pathfinder';
import { generateId } from '@/utils/generateId';
import { bundleLocations, bundleSegments } from '@/viewer/bundleGeometry';
import { savedRouteForeground } from '@/viewer/savedRouteForeground';
import { MAX_PATH_POINTS, parseRouting, type CanonicalPoint, type RouteGeometry } from '../../../viewer-runtime/protocol.mjs';
import { computedPathObjectIds } from './pathFinderEndpointVisibility';
import { useRoutingsViewerStyles } from './RoutingsViewerTab.styles';
import type { usePathFinder } from './hooks/usePathFinder';

type Controller = ReturnType<typeof usePathFinder>;
type Props = { pf: Controller; token: string; displayOwned: boolean; claimViewer: () => () => boolean;
  onOpenCable: (cable: PathFinderCable) => boolean; onClear: () => void; onBusyChange: (busy: boolean) => void };

async function readCable(state: PathFinderState, token: string, cable: PathFinderCable, assignedLocations: ReadonlyMap<string, PathFinderState['locations'][number]['binding']>, signal: AbortSignal) {
  const { projectId, activeModel } = state;
  async function endpoint(end: 'from' | 'to') {
    try { return await fetchCableEndpointContext(projectId, token, cable.id, end, signal); }
    catch (error) {
      // A missing binding still permits display of the recorded cable geometry.
      if (error instanceof CableEndpointApiError && error.status === 404) return null;
      throw error;
    }
  }
  const [from, to, saved] = await Promise.all([
    endpoint('from'), endpoint('to'),
    cable.designLength == null ? null : fetchHistoricalSavedPath(projectId, token, cable.id, signal),
  ]);
  if ([from, to].some(context => context && context.cableWriteRevision !== cable.cableWriteRevision))
    throw new Error('A cable changed. Refresh the bundle.');
  const { points, endpointObjectIds } = savedRouteForeground(state, projectId, cable, { from, to });
  let locatedEnds = 0;
  for (const end of ['from', 'to'] as const) {
    const context = end === 'from' ? from : to;
    const scope = context?.current;
    const match = end === 'from' ? cable.fromMatch : cable.toMatch;
    const binding = match.status === 'matched' && match.locationId ? assignedLocations.get(match.locationId) : null;
    const automatic = context?.automaticSelection;
    if (!points[end] && automatic && scope && scope.modelVersionId === activeModel.modelVersionId &&
      scope.selectionRevision === activeModel.selectionRevision && scope.contentFingerprint === activeModel.contentFingerprint &&
      scope.artifactId === state.artifacts[0]?.id) {
      points[end] = automatic.pointProjectMetres;
      endpointObjectIds.add('dbid:' + automatic.sdkObjectId);
    }
    if (!points[end] && binding?.status === 'confirmed' && binding.modelVersionId === activeModel.modelVersionId) {
      points[end] = binding.point;
      if (binding.objectId) endpointObjectIds.add(binding.objectId);
    }
    if (points[end]) locatedEnds++;
  }
  const scope = saved?.current, artifact = state.artifacts[0];
  if (saved && (!scope || !artifact || saved.routing !== cable.routing || saved.cableWriteRevision !== cable.cableWriteRevision ||
    saved.designLength !== String(cable.designLength) || scope.modelVersionId !== activeModel.modelVersionId ||
    scope.selectionRevision !== activeModel.selectionRevision || scope.contentFingerprint !== activeModel.contentFingerprint ||
    scope.artifactId !== artifact.id || scope.projectionSha256 !== artifact.snapshotSha256))
    throw new Error('The saved cable or model changed. Refresh the bundle.');
  const ids = computedPathObjectIds(saved?.objectIds ?? [], [...endpointObjectIds]);
  if (!ids) throw new Error('Cable foreground exceeds the viewer limit.');
  return { saved, ids, points, locatedEnds };
}

export function PathFinderBundles({ pf, token, displayOwned, claimViewer, onOpenCable, onClear, onBusyChange }: Props) {
  const styles = useRoutingsViewerStyles();
  const [openError, setOpenError] = useState<string | null>(null);
  const locations = useMemo(() => bundleLocations(pf.data?.cables ?? []), [pf.data?.cables]);
  const [key, setKey] = useState(''), [status, setStatus] = useState(''), [busy, setBusy] = useState(false);
  const [fullNetwork, setFullNetwork] = useState(false);
  const [pickedCables, setPickedCables] = useState<PathFinderCable[] | null>(null);
  const request = useRef<AbortController | null>(null);
  const latest = useRef(pf); latest.current = pf;
  useEffect(() => () => { request.current?.abort(); onBusyChange(false); }, [onBusyChange]);
  useEffect(() => {
    if (!displayOwned) { request.current?.abort(); setBusy(false); onBusyChange(false); setStatus(''); setPickedCables(null); setFullNetwork(false); }
  }, [displayOwned, onBusyChange]);
  const selected = locations.find(location => location.key === key);
  const cableList = (cables: PathFinderCable[], label: string) =>
    <ul className={styles.cableList} aria-label={label}>
      {cables.map(cable => <li key={cable.id}>
        <Button className={styles.cableRow} appearance="subtle" disabled={busy || pf.viewerPhase !== 'ready'}
          onClick={() => setOpenError(onOpenCable(cable) ? null : 'This cable cannot be opened in Path Finder.')}>
          {cable.tag || cable.cableId}
        </Button>
      </li>)}
    </ul>;
  async function show(network = false) {
    if ((!network && !selected) || busy) return;
    const label = network ? 'Full network' : selected?.name;
    const owned = claimViewer(), ticket = new AbortController();
    request.current?.abort(); request.current = ticket;
    const current = () => !ticket.signal.aborted && owned();
    setFullNetwork(network); setPickedCables(null); setBusy(true); onBusyChange(true); setStatus('Reading saved cable routes…');
    try {
      const state = await pf.refreshState();
      if (!current()) return;
      if (!state) throw new Error('Could not read the active project.');
      const cables = network ? state.cables : bundleLocations(state.cables).find(location => location.key === key)?.cables ?? [];
      const assignedLocations = new Map(state.locations.map(location => [location.id, location.binding]));
      const routes: { cableId: string; lines: CanonicalPoint[][] }[] = [], ids = new Set<number>(), names = new Set<string>();
      if (network) {
        for (const cable of cables) for (const match of [cable.fromMatch, cable.toMatch]) {
          const binding = match.status === 'matched' && match.locationId ? assignedLocations.get(match.locationId) : null;
          if (binding?.status !== 'confirmed' || binding.modelVersionId !== state.activeModel.modelVersionId || !binding.objectId) continue;
          for (const id of computedPathObjectIds([], [binding.objectId]) ?? []) ids.add(id);
        }
      }
      let complete = 0, partial = 0, unreadable = 0;
      const modelRoutes = new Map<string, RouteGeometry>();
      async function modelRoute(routing: string, cableId: string, endpoints: Parameters<Controller['readRouteGeometry']>[2]) {
        const cacheKey = JSON.stringify([routing, endpoints]);
        const cached = modelRoutes.get(cacheKey);
        if (cached) return cached;
        const geometry = await latest.current.readRouteGeometry(routing, cableId, endpoints);
        if (geometry) modelRoutes.set(cacheKey, geometry);
        return geometry;
      }
      // Bound API concurrency. The model reader resolves SDK geometry sequentially.
      for (let offset = 0; offset < cables.length; offset += 4) {
        const batch = cables.slice(offset, offset + 4);
        const reads = await Promise.allSettled(batch.map(cable => cable.routing?.trim()
          ? readCable(state, token, cable, assignedLocations, ticket.signal) : Promise.resolve(null)));
        for (const [i, result] of reads.entries()) {
          if (!current()) return;
          if (result.status === 'rejected') {
            if (result.reason?.status === 401 || result.reason?.status === 403) throw result.reason;
            unreadable++;
            continue;
          }
          if (!result.value) continue;
          const cable = batch[i], routing = cable.routing!;
          const { saved, points, ids: cableIds, locatedEnds } = result.value;
          let parsed: ReturnType<typeof parseRouting>;
          try { parsed = parseRouting(routing); }
          catch { unreadable++; continue; }
          let geometry: RouteGeometry | null;
          if (saved) {
            const reaches = (point: CanonicalPoint, target?: CanonicalPoint) =>
              !!target && Math.hypot(...point.map((value, axis) => value - target[axis])) < 0.001;
            geometry = { lines: [saved.points], objectIds: [], complete: locatedEnds === 2 &&
              reaches(saved.points[0], points.from) && reaches(saved.points[saved.points.length - 1], points.to) };
            if (!saved.objectIds?.length && parsed.segments.length) {
              const trays = await modelRoute(routing, cable.id, Object.keys(points).length ? points : undefined);
              if (!current()) return;
              geometry.objectIds = trays?.objectIds ?? [];
              geometry.complete &&= trays?.complete === true;
            }
          } else if (parsed.segments.length) {
            geometry = await modelRoute(routing, cable.id, Object.keys(points).length ? points : undefined);
          } else {
            // A SECONDARY-only route has no modelled tray centreline.
            geometry = null;
          }
          if (!current()) return;
          if (!geometry?.lines.some(line => line.length > 1)) continue;
          routes.push({ cableId: cable.id, lines: geometry.lines });
          for (const id of [...cableIds, ...geometry.objectIds]) ids.add(id);
          for (const segment of parsed.segments) names.add(segment.key);
          if (geometry.complete) complete++; else partial++;
        }
        setStatus('Reading cable routes: ' + Math.min(offset + batch.length, cables.length) + ' / ' + cables.length);
      }
      const { points, cableIds } = bundleSegments(routes);
      const cableById = new Map(cables.map(cable => [cable.id, cable]));
      if (points.length > MAX_PATH_POINTS) throw new Error('The combined geometry exceeds the viewer point limit.');
      if (points.length && !await pf.showPath({ pathId: generateId(), segmentPairs: true, points, objectIds: [...ids], routeNames: [...names] }, index => {
        if (current()) setPickedCables(index === null ? null : (cableIds[index] ?? []).flatMap(id => cableById.get(id) ?? []));
      }))
        throw new Error('The bundle could not be displayed in the active model.');
      if (current()) setStatus((label ?? '') + ' · ' + complete + ' complete · ' + partial + ' partial · ' +
        (cables.length - complete - partial - unreadable) + ' without drawable geometry' + (unreadable ? ' · ' + unreadable + ' could not be read' : ''));
    } catch (error) {
      if (current()) setStatus(error instanceof Error ? error.message : 'Could not load bundle.');
    } finally {
      if (current()) { setBusy(false); onBusyChange(false); }
    }
  }
  const hide = () => { request.current?.abort(); onClear(); };
  return <section aria-label="Cable bundles">
    <Field label="From / To location">
      {control => <select {...control} style={{width:'100%'}} value={selected?.key ?? ''} onChange={event => {
          request.current?.abort(); onClear(); setKey(event.target.value); setStatus(''); setOpenError(null);
        }}>
          <option value="">Select a location</option>
          {locations.map(location => <option key={location.key} value={location.key}>{location.name} ({location.cables.length})</option>)}
      </select>}
    </Field>
    <div style={{display:'flex',gap:6,flexWrap:'wrap',paddingBlock:8}}>
    <Button appearance="primary" disabled={!selected || busy || pf.busy || pf.viewerPhase !== 'ready'} onClick={() => void show()}>Show bundle</Button>
    <Button disabled={!displayOwned || fullNetwork} onClick={hide}>Hide bundle</Button>
    </div>
    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          <Button disabled={!pf.data?.cables.length || busy || pf.busy || pf.viewerPhase !== 'ready'}
            onClick={() => void show(true)}>Show full network</Button>
          <Button disabled={!displayOwned || !fullNetwork} onClick={hide}>Hide full network</Button>
    </div>
    {status && <div><Caption1 role="status">{status}</Caption1></div>}
    {openError && <Caption1 role="alert">{openError}</Caption1>}
    {displayOwned && !busy && !pickedCables && <div><Caption1>Click a yellow line to see its cables.</Caption1></div>}
    {pickedCables && <h3>Cables on selected segment ({pickedCables.length})</h3>}
    {pickedCables ? cableList(pickedCables, 'Cables on selected segment') : !fullNetwork && selected && cableList(selected.cables, 'Cables for selected location')}
  </section>;
}
