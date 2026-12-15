import type {
  CadSectionMetadata,
  CadSectionRoute,
} from '../../../viewer-runtime/cad-properties.mjs';
import { MAX_STEP_ASSEMBLY_PARTS } from '../../../shared/cadExportLimits';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { getApiBaseUrl } from '@/api/http';
import { alignConnectorPorts } from '@/viewer/componentTransforms';
import {
  eulerDegreesToQuaternion,
  quaternionToEulerDegrees,
  rotateAboutLocalAxis,
  orientAboutLocalPivot,
} from '../../../shared/cadRotation';
import { MATE_OPPOSING_FACE, type PocPort } from '@/viewer/pocConnectorCatalog';
import { resolveStraightCutSource, getInstanceCadPorts } from '../../../shared/cadLengths';
import type { ViewerController } from '@/viewer/ViewerController';
import { CadRoutesPanel } from './CadRoutesPanel';
import { ManualSectionPlacement } from './ManualSectionPlacement';
import type { CadRouteGroup } from '../../../shared/cadRouteGroups';
import type { MaterialComponent } from '../../../shared/materialCad';
import { replacementSectionKind } from '../../../shared/cadSectionReplacement';

type CatalogueItem = {
  id: string;
  partNumber: string;
  manufacturer: string;
  originalFilename: string;
  sourceSha256: string;
  conversionStatus: string;
  componentKind?: string;
  meshMetadata?: unknown;
  materialAssetId?: string | null;
  cadRevision?: number | null;
};
type Design = {
  id: string;
  modelVersionId: string;
  name: string;
  status: string;
  revision: number;
  activeModel: boolean;
};
type Connection = {
  id: string;
  sourceInstanceId: string;
  targetInstanceId: string;
  sourcePortId: string;
  targetPortId: string;
};
type Instance = {
  metadata?: CadSectionMetadata;
  route?: CadSectionRoute;
  revisionDraftId?: string | null;
  id: string;
  catalogItemId: string;
  partNumber: string;
  manufacturer: string;
  revision: number;
  xMm: number;
  yMm: number;
  zMm: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  lengthMm?: number | null;
};
type Props = {
  projectId: string;
  modelVersionId: string;
  token: string;
  catalogue: CatalogueItem[];
  materials?: MaterialComponent[];
  onCatalogueChanged?: () => Promise<void>;
  onPick: ViewerController['pickPoint'];
  onPickPlacement?: ViewerController['pickPlacementPoint'];
  onShow: ViewerController['showCadComponent'];
  onMove: ViewerController['moveCadComponent'];
  onFocus?: ViewerController['focusCadComponent'];
  onRemove?: ViewerController['removeCadComponent'];
  onColor?: ViewerController['setCadComponentColor'];
  onProperties?: ViewerController['setCadComponentProperties'];
  onVisibility?: (id: string, visible: boolean) => Promise<void>;
  onTraysChanged?: () => Promise<void>;
  newTrayMode?: boolean;
  newTrayEpoch?: number;
  onCloseNewTray?: () => void;
  onNewTray?: () => void;
  onBusyChange?: (busy: boolean) => void;
  externalBusy?: boolean;
};
type Coordinates = { x: string; y: string; z: string; rx: string; ry: string; rz: string };
const empty: Coordinates = { x: '0', y: '0', z: '0', rx: '0', ry: '0', rz: '0' };
const displayMillimetres = (value: number) => Number(value.toFixed(3));

const usePlacementStyles = makeStyles({
  panel: {
    minWidth: 0,
    overflowWrap: 'anywhere',
    '& select': { minWidth: 0, maxWidth: '100%', width: '100%' },
    '& fieldset': { minWidth: 0 },
  },
  group: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: tokens.spacingVerticalS,
    paddingBlock: tokens.spacingVerticalM,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    '& > button': { alignSelf: 'flex-start' },
  },
  list: {
    listStyleType: 'none',
    padding: 0,
    margin: 0,
    '& li + li': { marginTop: tokens.spacingVerticalXS },
    '& button': { textAlign: 'left', maxWidth: '100%', whiteSpace: 'normal' },
  },
  axes: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8rem), 1fr))',
    gap: tokens.spacingHorizontalS,
    '& input': { minWidth: 0, fontVariantNumeric: 'tabular-nums' },
  },
});

const placementRecovery: Record<string, string> = {
  STALE_OR_INACTIVE_INSTANCE: 'Reload the active design and check the section revision and connections before retrying.',
  CONNECTION_PORT_ALREADY_OCCUPIED: 'Choose a free connector or review the saved connection before disconnecting it.',
  INCOMPATIBLE_OR_UNALIGNED_PORTS: 'Choose compatible connectors and snap the section again before saving.',
  CUT_GEOMETRY_INVALID: 'Check the cut length or choose another STEP revision.',
  CUT_LENGTH_UNSUPPORTED: 'Choose a straight STEP component with measured dimensions.',
  INACTIVE_DESIGN: 'Reopen the active model before editing the design.',
};

function rotationFields(q: {
  x: number;
  y: number;
  z: number;
  w: number;
}): Pick<Coordinates, 'rx' | 'ry' | 'rz'> {
  const angles = quaternionToEulerDegrees(q);
  const display = (value: number) => String(Number(value.toFixed(10)));
  return { rx: display(angles.rx), ry: display(angles.ry), rz: display(angles.rz) };
}

function quaternionEuler(instance: Instance): Pick<Coordinates, 'rx' | 'ry' | 'rz'> {
  return rotationFields({ x: instance.qx, y: instance.qy, z: instance.qz, w: instance.qw });
}

export function CadPlacementPanel({
  projectId,
  modelVersionId,
  token,
  catalogue,
  materials = [],
  onCatalogueChanged,
  onPick,
  onPickPlacement,
  onShow,
  onMove,
  onFocus,
  onRemove,
  onColor,
  onProperties,
  onVisibility,
  onTraysChanged,
  newTrayMode,
  newTrayEpoch = 0,
  onCloseNewTray,
  onNewTray,
  onBusyChange,
  externalBusy = false,
}: Props) {
  const styles = usePlacementStyles();
  const renderedMeshes = useRef(new Map<string, string>());
  const rendering = useRef(Promise.resolve());
  const [displayedIds, setDisplayedIds] = useState<string[]>([]);
  const [displaying, setDisplaying] = useState(false);
  const [designId, setDesignId] = useState<string | null>(null);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [editingId, setEditingId] = useState<string>('');
  const [replacementAsset, setReplacementAsset] = useState('');
  const [removeCandidate, setRemoveCandidate] = useState<Instance | null>(null);
  const [snapTarget, setSnapTarget] = useState('');
  const [snapTargetPort, setSnapTargetPort] = useState('');
  const [snapSourcePort, setSnapSourcePort] = useState('');
  const [pendingSnap, setPendingSnap] = useState<{
    targetInstanceId: string;
    targetPortName: PocPort['id'];
    sourcePortName: PocPort['id'];
  } | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [coordinates, setCoordinates] = useState<Coordinates>(empty);
  const [lengthMm, setLengthMm] = useState('6000');
  const [moveStepMm, setMoveStepMm] = useState('50');
  const [rotateStepDegrees, setRotateStepDegrees] = useState('90');
  const [rotationPivot, setRotationPivot] = useState<'start' | 'center' | 'end'>('start');
  const [meshCenter, setMeshCenter] = useState<{
    catalogId: string;
    point: { x: number; y: number; z: number };
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [routeGroups, setRouteGroups] = useState<CadRouteGroup[]>([]);
  const [selectedRoute, setSelectedRoute] = useState<CadRouteGroup | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeDirty, setRouteDirty] = useState(false);
  const [newDraftInstanceIds, setNewDraftInstanceIds] = useState<string[]>([]);
  const [newSection, setNewSection] = useState(false);
  const [updatedRoute, setUpdatedRoute] = useState<CadRouteGroup>();
  const [hiddenSectionIds, setHiddenSectionIds] = useState<string[]>([]);
  const hiddenSections = useRef(new Set<string>());
  const changeSectionVisibility = onVisibility
    ? async (id: string, visible: boolean) => {
        await onVisibility(id, visible);
        if (visible) hiddenSections.current.delete(id);
        else hiddenSections.current.add(id);
        setHiddenSectionIds((old) =>
          visible ? old.filter((value) => value !== id) : [...new Set([...old, id])],
        );
      }
    : undefined;
  const managedCreation = newTrayMode !== undefined;
  const toolsOpen = !managedCreation || newTrayMode || newSection || Boolean(editingId);
  const revisionId = selectedRoute?.revisionOfRouteId ? selectedRoute.id : undefined;
  const publishedMembers = routeGroups.find((route) => route.id === selectedRoute?.revisionOfRouteId)?.instanceIds;
  const sceneInstances = useMemo(
    () => instances.filter((instance) =>
      (instance.revisionDraftId == null || instance.revisionDraftId === revisionId) &&
      !publishedMembers?.includes(instance.id)),
    [instances, publishedMembers, revisionId],
  );
  const visibleIds = useMemo(() => {
    if (revisionId && selectedRoute) return selectedRoute.instanceIds;
    if (!managedCreation) return sceneInstances.map((instance) => instance.id);
    if (selectedRoute) return selectedRoute.instanceIds;
    const assigned = new Set(routeGroups.flatMap((route) => route.instanceIds));
    return instances
      .filter((instance) => !instance.revisionDraftId && !instance.route?.id && !assigned.has(instance.id))
      .map((instance) => instance.id);
  }, [managedCreation, instances, selectedRoute, routeGroups, sceneInstances, revisionId]);
  const visibleSet = new Set(visibleIds);
  const visibleInstances = instances.filter((instance) => visibleSet.has(instance.id));
  const visibleConnections = connections.filter(
    (link) => !managedCreation || (visibleSet.has(link.sourceInstanceId) && visibleSet.has(link.targetInstanceId)),
  );
  const instanceLabels = new Map(visibleInstances.map(({ id, partNumber }) => [
    id, `${partNumber} · ${id.slice(0, 8)}`,
  ]));
  useEffect(() => {
    onBusyChange?.(busy || routeBusy);
  }, [busy, routeBusy, onBusyChange]);
  useEffect(() => {
    setNewSection(false);
    setUpdatedRoute(undefined);
    setSelectedRoute(null);
    setEditingId('');
    setSelectedId('');
    setCoordinates(empty);
    setPendingSnap(null);
    setNewDraftInstanceIds([]);
    setNotice('');
    setRouteDirty(false);
  }, [newTrayEpoch]);
  const selectRoute = useCallback(
    (route: CadRouteGroup | null) => {
      setNewSection(false);
      setSnapTarget('');
      setSnapTargetPort('');
      setSnapSourcePort('');
      setSelectedRoute(route);
      setEditingId('');
      setSelectedId('');
      setCoordinates(empty);
      setPendingSnap(null);
      if (route) {
        setNewDraftInstanceIds([]);
        onCloseNewTray?.();
      }
    },
    [onCloseNewTray],
  );
  const base = `${getApiBaseUrl()}/api/projects/${projectId}/cad-design`;
  const activeCatalogue = catalogue.filter(
    (item) => item.conversionStatus === 'ready' && item.materialAssetId,
  );
  const editing = instances.find((instance) => instance.id === editingId);
  const chosenPart = catalogue.find((item) => item.id === selectedId);
  const editingRoute = editing && routeGroups.find(route => route.instanceIds.includes(editing.id));
  const editingKind = chosenPart && replacementSectionKind({ ...chosenPart, componentKind: chosenPart.componentKind ?? null });
  const replacements = materials.filter(part => part.latestAssetId &&
    part.latestAssetId !== chosenPart?.materialAssetId && (!editingKind || editingKind === replacementSectionKind({
      originalFilename: part.latestFilename ?? '', sourceSha256: part.latestSha256 ?? '', componentKind: part.componentKind,
    })));
  const straightSource = chosenPart && editingKind === 'straight'
    ? resolveStraightCutSource(chosenPart.originalFilename, chosenPart.sourceSha256, chosenPart)
    : undefined;
  const canSetLength = Boolean(straightSource);
  const stockLengthMm = straightSource?.lengthMm ?? 6000;
  const validLength =
    Number.isFinite(Number(lengthMm)) && Number(lengthMm) >= 1 && Number(lengthMm) <= stockLengthMm;
  const selectedLength =
    canSetLength && validLength && Number(lengthMm) !== stockLengthMm ? Number(lengthMm) : null;
  const editingConnected = Boolean(
    editing &&
      connections.some(
        (row) => row.sourceInstanceId === editing.id || row.targetInstanceId === editing.id,
      ),
  );
  const sourcePorts = getInstanceCadPorts(
    chosenPart?.originalFilename ?? '',
    chosenPart?.sourceSha256 ?? '',
    selectedLength,
    chosenPart,
  );
  const startPivot = sourcePorts.find((port) => port.id === 'start')?.local.position;
  const endPivot = sourcePorts.find((port) => port.id === 'end')?.local.position;
  const centerPivot =
    canSetLength && startPivot && endPivot
      ? {
          x: (startPivot.x + endPivot.x) / 2,
          y: (startPivot.y + endPivot.y) / 2,
          z: (startPivot.z + endPivot.z) / 2,
        }
      : meshCenter?.catalogId === selectedId
        ? meshCenter.point
        : undefined;
  const pivotPoint =
    rotationPivot === 'start' ? startPivot : rotationPivot === 'end' ? endPivot : centerPivot;
  const target = instances.find((instance) => instance.id === snapTarget);
  const targetPart = catalogue.find((item) => item.id === target?.catalogItemId);
  const targetPorts = getInstanceCadPorts(
    targetPart?.originalFilename ?? '',
    targetPart?.sourceSha256 ?? '',
    target?.lengthMm ?? null,
    targetPart,
  );
  const newSectionBlocker = selectedRoute && selectedRoute.status !== 'draft'
    ? 'Open a revision draft before adding a section to a published route.'
    : routeDirty ? 'Save the draft before adding a section.' : '';
  const coordinateErrors = (['x', 'y', 'z'] as const).filter((axis) => {
    const value = Number(coordinates[axis]);
    return coordinates[axis].trim() === '' || !Number.isFinite(value) || Math.abs(value) > 1e9;
  });
  function getPlacementBlocker() {
    if (!selectedId) return activeCatalogue.length
      ? 'Select a catalogue component to place it.'
      : 'Select a 3D-ready STEP revision from Materials first.';
    if (!activeCatalogue.some((item) => item.id === selectedId))
      return 'This revision is unavailable for placement. Select a 3D-ready component.';
    if (editingRoute?.status === 'published')
      return 'Open a revision draft to change the position of a published section.';
    if (editingConnected) return 'Disconnect this section before changing its individual position.';
    if (canSetLength && !validLength) return `Enter a length from 1 to ${stockLengthMm} mm.`;
    return coordinateErrors.length ? 'Correct the highlighted coordinates before saving.' : '';
  }
  const placementBlocker = getPlacementBlocker();

  const api = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const response = await fetch(`${base}${path}`, {
        ...init,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...init.headers },
      });
      if (!response.ok) {
        let code = `HTTP ${response.status}`;
        try {
          const payload: { code?: string; message?: string; error?: string } = await response.json();
          const guidance = payload.message || payload.error || (payload.code && placementRecovery[payload.code]);
          // A stale delete has its own recovery path that reloads the selection.
          if (payload.code === 'STALE_INSTANCE') code = payload.code;
          else if (payload.code && guidance) code = `${payload.code} · ${guidance}`;
          else code = guidance || payload.code || code;
        } catch {
          /* Safe error only */
        }
        throw new Error(code);
      }
      return response;
    },
    [base, token],
  );

  useEffect(() => {
    if (!selectedId || canSetLength) return;
    const controller = new AbortController();
    void api(`/catalog/${selectedId}/mesh`, { signal: controller.signal })
      .then((response) => response.json())
      .then((mesh) => {
        const bounds = mesh.boundsMm;
        if (
          !controller.signal.aborted &&
          bounds?.min?.length === 3 &&
          bounds?.max?.length === 3 &&
          [...bounds.min, ...bounds.max].every(Number.isFinite)
        ) {
          setMeshCenter({
            catalogId: selectedId,
            point: {
              x: (bounds.min[0] + bounds.max[0]) / 2,
              y: (bounds.min[1] + bounds.max[1]) / 2,
              z: (bounds.min[2] + bounds.max[2]) / 2,
            },
          });
        }
      })
      .catch(() => {
        /* Unavailable geometry keeps the centre pivot disabled. */
      });
    return () => controller.abort();
  }, [api, selectedId, canSetLength]);

  const placementRequest = useCallback((path: string, init?: RequestInit) =>
    api(`/designs/${designId}${path}`, init), [api, designId]);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const response = await api('/designs', { signal });
      const data: { designs: Design[] } = await response.json();
      const current = data.designs.find(
        (row) => row.modelVersionId === modelVersionId && row.activeModel,
      );
      if (!current) {
        if (!signal?.aborted) {
          setDesignId(null);
          setInstances([]);
          setConnections([]);
        }
        return;
      }
      const listing = await api(`/designs/${current.id}/instances`, { signal });
      const details: { instances: Instance[] } = await listing.json();
      const graph = await api(`/designs/${current.id}/connections`, { signal });
      const links: { connections: Connection[] } = await graph.json();
      if (!signal?.aborted) {
        setDesignId(current.id);
        setInstances(details.instances);
        setConnections(links.connections);
      }
    },
    [api, modelVersionId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setDesignId(null);
    setInstances([]);
    setNotice('');
    setLoading(true);
    void reload(controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted)
          setNotice(error instanceof Error ? error.message : 'Unable to load placements.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reload]);

  // Recreate saved CAD instances after a Viewer reload. This is a display
  // side effect only; source STEP objects and project model remain immutable.
  useEffect(() => {
    if (!designId) {
      setDisplayedIds([]);
      setDisplaying(false);
      return;
    }
    const controller = new AbortController();
    const confirmed: string[] = [];
    setDisplayedIds([]);
    setDisplaying(true);
    const display = async () => {
      if (controller.signal.aborted) return;
      const visible = new Set(sceneInstances.map((instance) => instance.id));
      if (onRemove) {
        for (const id of renderedMeshes.current.keys()) {
          if (controller.signal.aborted) return;
          if (visible.has(id)) continue;
          try {
            await onRemove(id);
            renderedMeshes.current.delete(id);
          } catch (error) {
            if (!controller.signal.aborted)
              setNotice(error instanceof Error ? error.message : 'Could not clear the previous 3D placements.');
          }
        }
      }
      for (const instance of sceneInstances) {
        if (controller.signal.aborted) return;
        try {
          const transform = {
            positionMm: { x: instance.xMm, y: instance.yMm, z: instance.zMm },
            rotation: { x: instance.qx, y: instance.qy, z: instance.qz, w: instance.qw },
          };
          const meshKey = `${instance.catalogItemId}:${instance.lengthMm ?? 'stock'}`;
          let needsMesh = renderedMeshes.current.get(instance.id) !== meshKey;
          if (!needsMesh) {
            try {
              await onMove(instance.id, transform);
            } catch {
              needsMesh = true;
            }
          }
          if (needsMesh) {
            const meshPath =
              instance.lengthMm != null
                ? `/designs/${designId}/instances/${instance.id}/mesh`
                : `/catalog/${instance.catalogItemId}/mesh`;
            const response = await api(meshPath, { signal: controller.signal });
            const mesh: unknown = await response.json();
            if (controller.signal.aborted) return;
            await onShow(instance.id, mesh, transform);
            renderedMeshes.current.set(instance.id, meshKey);
            if (hiddenSections.current.has(instance.id)) await onVisibility?.(instance.id, false);
          }
          if (!controller.signal.aborted && onProperties && instance.metadata && instance.route)
            await onProperties(instance.id, instance.metadata, instance.route);
          if (!controller.signal.aborted) {
            confirmed.push(instance.id);
            setDisplayedIds([...confirmed]);
            setNotice((previous) =>
              previous.includes('Displaying the 3D mesh')
                ? 'Component saved and displayed in 3D.'
                : previous,
            );
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            setNotice(
              error instanceof Error
                ? `3D rendering: ${error.message}`
                : '3D rendering unavailable.',
            );
          }
        }
      }
    };
    rendering.current = rendering.current.then(display).finally(() => {
      if (!controller.signal.aborted) setDisplaying(false);
    });
    return () => controller.abort();
  }, [sceneInstances, designId, api, onShow, onMove, onProperties, onRemove, onVisibility]);

  useEffect(() => {
    renderedMeshes.current.clear();
    hiddenSections.current.clear();
    setDisplayedIds([]);
  }, [projectId, modelVersionId, token]);

  const focusSelected = async () => {
    if (
      !onFocus ||
      !editingId ||
      busy ||
      routeBusy ||
      externalBusy ||
      displaying ||
      !displayedIds.includes(editingId)
    )
      return;
    setBusy(true);
    try {
      await onFocus(editingId);
      setNotice('Camera focused on the selected saved component.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not focus the selected component.');
    } finally {
      setBusy(false);
    }
  };

  const selectInstance = (id: string) => {
    setReplacementAsset('');
    setNewSection(false);
    setPendingSnap(null);
    setSnapTarget('');
    setSnapTargetPort('');
    setSnapSourcePort('');
    const instance = instances.find((row) => row.id === id);
    setEditingId(id);
    if (!instance) return;
    setSelectedId(instance.catalogItemId);
    const part = catalogue.find(item => item.id === instance.catalogItemId);
    const originalLength = part ? resolveStraightCutSource(part.originalFilename, part.sourceSha256, part)?.lengthMm : undefined;
    setLengthMm(String(instance.lengthMm ?? originalLength ?? 6000));
    setCoordinates({
      x: String(instance.xMm),
      y: String(instance.yMm),
      z: String(instance.zMm),
      ...quaternionEuler(instance),
    });
  };

  const pickRouteSection = async () => {
    if (!selectedRoute || !onPickPlacement) return;
    setBusy(true);
    setNotice(`Click a section of ${selectedRoute.revisionOfRouteName ?? selectedRoute.name} in the 3D view.`);
    try {
      const { cadInstanceId } = await onPickPlacement({ cadInstanceIds: selectedRoute.instanceIds });
      if (cadInstanceId && selectedRoute.instanceIds.includes(cadInstanceId)) {
        selectInstance(cadInstanceId);
        setNotice('');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not select the section.');
    } finally {
      setBusy(false);
    }
  };

  const nudge = (axis: 'x' | 'y' | 'z', direction: -1 | 1) => {
    const step = Number(moveStepMm);
    const current = Number(coordinates[axis]);
    if (
      !Number.isFinite(step) ||
      step <= 0 ||
      step > 10000 ||
      !Number.isFinite(current) ||
      Math.abs(current + direction * step) > 1e9
    ) {
      setNotice('Choose a step between 0 and 10000 mm within the model coordinate range.');
      return;
    }
    setPendingSnap(null);
    setCoordinates((old) => ({ ...old, [axis]: String(current + direction * step) }));
    setNotice(`Moved ${axis.toUpperCase()} by ${direction * step} mm. Save to persist.`);
  };

  const orient = (rotation: { x: number; y: number; z: number; w: number }) => {
    if (!pivotPoint) throw new Error('Choose an available rotation point.');
    const result = orientAboutLocalPivot(
      {
        position: { x: Number(coordinates.x), y: Number(coordinates.y), z: Number(coordinates.z) },
        rotation: eulerDegreesToQuaternion(
          Number(coordinates.rx),
          Number(coordinates.ry),
          Number(coordinates.rz),
        ),
      },
      rotation,
      pivotPoint,
    );
    setCoordinates({
      x: String(result.position.x),
      y: String(result.position.y),
      z: String(result.position.z),
      ...rotationFields(result.rotation),
    });
    setPendingSnap(null);
  };

  const rotateLocal = (axis: 'x' | 'y' | 'z', direction: -1 | 1) => {
    if (editingConnected || busy || !selectedId || !pivotPoint) return;
    const step = Number(rotateStepDegrees);
    if (!Number.isFinite(step) || step <= 0 || step > 360) {
      setNotice('Enter a rotation step greater than 0 and at most 360 degrees.');
      return;
    }
    try {
      const q = eulerDegreesToQuaternion(
        Number(coordinates.rx),
        Number(coordinates.ry),
        Number(coordinates.rz),
      );
      orient(rotateAboutLocalAxis(q, axis, direction * step));
      setNotice(
        `Rotated around local ${axis} at ${rotationPivot} by ${direction * step} degrees. Save to apply in 3D.`,
      );
    } catch {
      setNotice('Enter finite rotation angles.');
    }
  };

  const pickPosition = async () => {
    if (busy) return;
    setBusy(true);
    setNotice('Click a surface on the active 3D model.');
    try {
      const selection = await onPick();
      const [x, y, z] = selection.point;
      if (![x, y, z].every(Number.isFinite)) throw new Error('Selected point is not finite.');
      setPendingSnap(null);
      setCoordinates((old) => ({
        ...old,
        x: String(x * 1000),
        y: String(y * 1000),
        z: String(z * 1000),
      }));
      setNotice('Model point selected. Adjust XYZ or rotation, then Save.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not pick a model point.');
    } finally {
      setBusy(false);
    }
  };

  const snap = () => {
    if (!target || target.id === editingId) {
      setNotice('Select another saved component as the snap target.');
      return;
    }
    const sourcePort = sourcePorts.find((port) => port.id === snapSourcePort);
    const targetPort = targetPorts.find((port) => port.id === snapTargetPort);
    if (!sourcePort || !targetPort || sourcePort.profile !== targetPort.profile) {
      setNotice('Choose compatible and verified source/target connection ports.');
      return;
    }
    try {
      const snapped = alignConnectorPorts(
        {
          position: { x: target.xMm, y: target.yMm, z: target.zMm },
          rotation: { x: target.qx, y: target.qy, z: target.qz, w: target.qw },
        },
        targetPort.local,
        sourcePort.local,
        MATE_OPPOSING_FACE,
      );
      const angles = quaternionEuler({
        qx: snapped.rotation.x,
        qy: snapped.rotation.y,
        qz: snapped.rotation.z,
        qw: snapped.rotation.w,
      } as Instance);
      setCoordinates({
        x: String(snapped.position.x),
        y: String(snapped.position.y),
        z: String(snapped.position.z),
        ...angles,
      });
      setPendingSnap({
        targetInstanceId: target.id,
        targetPortName: targetPort.id,
        sourcePortName: sourcePort.id,
      });
      setNotice(
        'Connector snap calculated. Save the position and verify fit and clearance in 3D.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Connector snap failed.');
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || routeBusy || externalBusy || placementBlocker) return;
    const numeric = [
      coordinates.x,
      coordinates.y,
      coordinates.z,
      coordinates.rx,
      coordinates.ry,
      coordinates.rz,
    ].map(Number);
    if (
      numeric.some((value) => !Number.isFinite(value)) ||
      numeric.slice(0, 3).some((value) => Math.abs(value) > 1e9)
    ) {
      setNotice('All coordinates must be finite and within the project millimetre range.');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      let currentId = designId;
      if (!currentId) {
        const design = await api('/designs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelVersionId, name: 'Aalborg proposed cable trays' }),
        });
        const created: { id: string } = await design.json();
        currentId = created.id;
        setDesignId(currentId);
      }
      const body = JSON.stringify({
        catalogItemId: selectedId,
        ...(canSetLength ? { lengthMm: selectedLength } : {}),
        transform: {
          positionMm: { x: numeric[0], y: numeric[1], z: numeric[2] },
          rotation: eulerDegreesToQuaternion(numeric[3], numeric[4], numeric[5]),
        },
      });
      let savedId = editing?.id ?? '';
      if (editing) {
        await api(`/designs/${currentId}/instances/${editing.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedRevision: editing.revision,
            transform: JSON.parse(body).transform,
            ...(canSetLength ? { lengthMm: selectedLength } : {}),
          }),
        });
        setNotice('Position saved to the current proposed design.');
      } else {
        const created = await api(`/designs/${currentId}/instances`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        const payload: { id: string } = await created.json();
        savedId = payload.id;
        // Retain the saved ID if a later connection or membership write fails.
        setEditingId(savedId);
        if (newTrayMode) setNewDraftInstanceIds((ids) => [...new Set([...ids, savedId])]);
        setNotice('New component placement saved. Displaying the 3D mesh…');
      }
      if (pendingSnap) {
        try {
          await api(`/designs/${currentId}/connections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sourceInstanceId: savedId,
              sourcePortName: pendingSnap.sourcePortName,
              targetInstanceId: pendingSnap.targetInstanceId,
              targetPortName: pendingSnap.targetPortName,
            }),
          });
          setNotice('Component position and connector relationship saved.');
          setPendingSnap(null);
        } catch (error) {
          setNotice(
            `Position saved, but connector relation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      }
      if (newSection && selectedRoute && !editing) {
        try {
          const response = await api(`/designs/${currentId}/routes/${selectedRoute.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: selectedRoute.name,
              tag: selectedRoute.tag,
              color: selectedRoute.color,
              purpose: selectedRoute.purpose,
              instanceIds: [...new Set([...selectedRoute.instanceIds, savedId])],
              expectedRevision: selectedRoute.revision,
            }),
          });
          const data: { route: CadRouteGroup } = await response.json();
          setSelectedRoute(data.route);
          setUpdatedRoute(data.route);
        } catch (error) {
          setNotice(
            `Section saved, but could not add it to ${selectedRoute.revisionOfRouteName ?? selectedRoute.name}: ${error instanceof Error ? error.message : 'unknown error'}. Use Add existing section to retry.`,
          );
        }
        setNewSection(false);
      }
      await reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save placement.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (connectionId: string) => {
    if (!designId || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await api(`/designs/${designId}/connections/${connectionId}`, { method: 'DELETE' });
      await reload();
      setPendingSnap(null);
      setNotice('Connector relationship removed. Check for remaining connections before moving the section.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not disconnect components.');
    } finally {
      setBusy(false);
    }
  };

  const refreshSelectedRoute = async () => {
    if (!selectedRoute) return;
    const response = await placementRequest('/routes');
    const { routes }: { routes: CadRouteGroup[] } = await response.json();
    const fresh = routes.find(route => route.id === selectedRoute.id) ?? null;
    setRouteGroups(routes);
    setSelectedRoute(fresh);
    setUpdatedRoute(fresh ?? undefined);
  };

  const replaceSection = async () => {
    const replacement = replacements.find(part => part.latestAssetId === replacementAsset);
    if (!designId || !editing || !replacement || busy || externalBusy || routeBusy || routeDirty) return;
    setBusy(true);
    setNotice('');
    try {
      let catalogItemId = activeCatalogue.find(item => item.materialAssetId === replacementAsset)?.id;
      if (!catalogItemId) {
        const response = await api('/catalog', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assetId: replacementAsset }),
        });
        const item: { id: string } = await response.json();
        catalogItemId = item.id;
        await onCatalogueChanged?.();
      }
      await placementRequest(`/instances/${editing.id}/replace`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          catalogItemId, expectedRevision: editing.revision,
          expectedRouteId: editingRoute?.id ?? editing.route?.id ?? editing.revisionDraftId ?? null,
        }),
      });
      setEditingId('');
      setSelectedId('');
      setPendingSnap(null);
      setReplacementAsset('');
      try {
        await Promise.all([reload(), refreshSelectedRoute()]);
        setNotice(`Replaced ${editing.manufacturer} ${editing.partNumber} with ${replacement.manufacturer} ${replacement.partNumber}.`);
      } catch {
        setNotice('Section replaced. Reload the view to see the saved change.');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not replace the section.');
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async () => {
    if (
      !removeCandidate ||
      !designId ||
      !onRemove ||
      busy ||
      routeBusy ||
      externalBusy ||
      displaying
    )
      return;
    const candidate = removeCandidate;
    setBusy(true);
    setNotice('');
    try {
      await api(`/designs/${designId}/instances/${candidate.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: candidate.revision }),
      });
      renderedMeshes.current.delete(candidate.id);
      setDisplayedIds((ids) => ids.filter((id) => id !== candidate.id));
      setInstances((rows) => rows.filter((row) => row.id !== candidate.id));
      setNewDraftInstanceIds((ids) => ids.filter((id) => id !== candidate.id));
      setConnections((rows) =>
        rows.filter(
          (row) => row.sourceInstanceId !== candidate.id && row.targetInstanceId !== candidate.id,
        ),
      );
      setEditingId('');
      setSelectedId('');
      setCoordinates(empty);
      setPendingSnap(null);
      setSnapTarget('');
      setSnapTargetPort('');
      setSnapSourcePort('');
      setRemoveCandidate(null);
      try {
        await onRemove(candidate.id);
        setNotice('Component and its connector relationships removed from this proposal.');
      } catch {
        setNotice(
          'Component removed from the proposal. Reload the 3D view to clear its remaining display.',
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'STALE_INSTANCE') {
        setRemoveCandidate(null);
        await reload().catch(() => {});
        setNotice('This component changed. Select it again before removing it.');
      } else {
        setNotice(error instanceof Error ? error.message : 'Could not remove the component.');
      }
    } finally {
      setBusy(false);
    }
  };

  const download = async (
    extension: 'materials.csv' | 'assembly.step',
    scope: 'selected' | 'all',
  ) => {
    if (
      !designId ||
      busy ||
      routeBusy ||
      externalBusy ||
      (scope === 'selected' && (!selectedRoute || selectedRoute.revisionOfRouteId || routeDirty))
    )
      return;
    const route = scope === 'selected' ? selectedRoute : null;
    const count = route ? route.instanceIds.length : instances.filter((instance) => !instance.revisionDraftId).length;
    if (extension === 'assembly.step' && count > MAX_STEP_ASSEMBLY_PARTS) {
      setNotice(
        `STEP export supports at most ${MAX_STEP_ASSEMBLY_PARTS} saved components. Select a smaller route; all components can still be exported as a materials list.`,
      );
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const response = await api(
        `/designs/${designId}/${extension}${route ? `?routeId=${encodeURIComponent(route.id)}` : ''}`,
      );
      const data = await response.blob();
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      const name = route
        ? route.name.replace(/[^A-Za-z0-9_.-]/g, '_') || 'selected-route'
        : 'all-placed-components';
      link.download = `${name}${extension === 'materials.csv' ? '-materials.csv' : '.step'}`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 15000);
      setNotice(`Export prepared: ${link.download}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Proposed component placements" className={styles.panel}>
      <section aria-label="Component selection" className={styles.group}>
        <Subtitle2 as="h4">Component selection</Subtitle2>
        {loading ? <Spinner size="tiny" label="Reading proposal…" /> : null}
        {selectedRoute || newTrayMode ? (
          <div>
            {selectedRoute ? <Caption1 block>Selected route: {selectedRoute.revisionOfRouteName ?? selectedRoute.name}{revisionId ? ' · revision draft' : ''}</Caption1> : null}
            <Button
              disabled={busy || routeBusy || externalBusy || Boolean(newSectionBlocker)}
              onClick={() => {
                setNewSection(Boolean(selectedRoute));
                setEditingId('');
                setSelectedId('');
                setLengthMm('6000');
                setCoordinates(empty);
                setPendingSnap(null);
                setSnapTarget('');
                setSnapTargetPort('');
                setSnapSourcePort('');
                setNotice(
                  'Choose a component and a snap target, or pick a position in the 3D model.',
                );
              }}
            >
              New section
            </Button>
            {newSectionBlocker && <Caption1 block>{newSectionBlocker}</Caption1>}
            {newSection ? (
              <Button
                disabled={busy || routeBusy || externalBusy}
                onClick={() => {
                  setNewSection(false);
                  setSelectedId('');
                  setPendingSnap(null);
                }}
              >
                Cancel new section
              </Button>
            ) : null}
          </div>
        ) : null}
        <Caption1>
          Saved component instances: {instances.length}; saved connector relationships:{' '}
          {connections.length}
        </Caption1>
        <div>
          <Caption1>
            {displaying
              ? 'Displaying saved components…'
              : `${displayedIds.filter((id) => sceneInstances.some((instance) => instance.id === id)).length} of ${sceneInstances.length} saved components ready in 3D`}
          </Caption1>
        </div>
        {managedCreation ? (
          <Caption1>
            {selectedRoute
              ? `Components in ${selectedRoute.revisionOfRouteName ?? selectedRoute.name}: ${visibleInstances.length}`
              : newTrayMode
                ? `New tray — unassigned components: ${visibleInstances.length}`
                : `Unassigned components: ${visibleInstances.length}. Select a component to edit, or choose a complete route below.`}
          </Caption1>
        ) : null}
        {managedCreation && !selectedRoute ? <h4>CAD routes</h4> : null}
        {selectedRoute && onPickPlacement && (
          <Button type="button" disabled={busy || routeBusy || externalBusy || displaying || !visibleInstances.length}
            onClick={() => void pickRouteSection()}>Pick section in 3D</Button>
        )}
        <ul aria-label="Placed tray components" className={styles.list}>
          {visibleInstances.map((instance) => (
            <li key={instance.id}>
              <Button
                appearance={editingId === instance.id ? 'primary' : 'subtle'}
                aria-pressed={editingId === instance.id}
                onClick={() => selectInstance(instance.id)}
                disabled={busy || routeBusy || externalBusy}
              >
                {instance.manufacturer} {instance.partNumber}
                {instance.lengthMm != null ? ` · ${displayMillimetres(instance.lengthMm)} mm` : ''} —
                X {displayMillimetres(instance.xMm)}, Y {displayMillimetres(instance.yMm)}, Z{' '}
                {displayMillimetres(instance.zMm)} mm
              </Button>
            </li>
          ))}
        </ul>

        {editing ? (
          <Caption1 block>
            {editing.partNumber} · placement revision {editing.revision}
            {chosenPart?.cadRevision != null && ` · STEP revision ${chosenPart.cadRevision}`}
            {hiddenSectionIds.includes(editing.id) && ' · Hidden in 3D'}
          </Caption1>
        ) : visibleInstances.length ? (
          <Caption1 block>Select a saved component to zoom to it, edit it or remove it.</Caption1>
        ) : null}
        <Button
          type="button"
          disabled={
            busy ||
            routeBusy ||
            externalBusy ||
            displaying ||
            !onFocus ||
            !editing ||
            !displayedIds.includes(editingId)
          }
          onClick={() => {
            void focusSelected();
          }}
        >
          Zoom to selected component
        </Button>
        <Button
          type="button"
          disabled={
            busy || routeBusy || externalBusy || displaying || !onRemove || !editing || !designId
          }
          onClick={() => {
            if (editing) setRemoveCandidate({ ...editing });
          }}
        >
          Remove selected component
        </Button>
        <Dialog
          open={removeCandidate !== null}
          onOpenChange={(_, data) => {
            if (!busy && !data.open) setRemoveCandidate(null);
          }}
        >
          <DialogSurface>
            <DialogBody>
              <DialogTitle>Remove component from proposal?</DialogTitle>
              <DialogContent>
                <Body1>
                  {removeCandidate?.partNumber} and its connector relationships will be removed from
                  this proposal.
                </Body1>
                {removeCandidate ? (
                  <p>
                    X {removeCandidate.xMm}, Y {removeCandidate.yMm}, Z {removeCandidate.zMm} mm
                  </p>
                ) : null}
                <p>The Materials product and its STEP revisions remain available.</p>
              </DialogContent>
              <DialogActions>
                <Button
                  disabled={busy || routeBusy || externalBusy}
                  onClick={() => setRemoveCandidate(null)}
                >
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  disabled={busy || routeBusy || externalBusy || displaying}
                  onClick={() => {
                    void removeSelected();
                  }}
                >
                  Remove component
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      </section>
      {designId && onPickPlacement && (editingId || selectedRoute) ? (
        <ManualSectionPlacement
          key={`${projectId}:${modelVersionId}:${designId}`}
          instances={instances} catalogue={catalogue} editingId={editingId} route={selectedRoute}
          disabled={busy || routeBusy || externalBusy || displaying || routeDirty}
          pick={onPickPlacement} request={placementRequest} onBusyChange={setBusy}
          onMoved={async () => {
            try {
              await refreshSelectedRoute();
              await reload();
              setNotice('Selected sections moved and saved at the destination point.');
            } catch (error) {
              setNotice(`Position saved, but refresh failed. Reload the view before moving again. ${error instanceof Error ? error.message : ''}`);
            } finally {
              setEditingId(''); setSelectedId(''); setCoordinates(empty); setPendingSnap(null);
            }
          }}
        />
      ) : null}
      {toolsOpen ? (
        <fieldset
          aria-label="Component placement tools"
          disabled={busy || routeBusy || externalBusy}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
          <Subtitle2 as="h4">{editing ? 'Edit position' : 'Place component'}</Subtitle2>
          {!managedCreation || newTrayMode || newSection ? (
            <Field label="Catalogue component">
              <select
                aria-label="Catalogue component"
                value={selectedId}
                disabled={busy || !activeCatalogue.length}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setEditingId('');
                  const part = catalogue.find(item => item.id === e.target.value);
                  const originalLength = part ? resolveStraightCutSource(part.originalFilename, part.sourceSha256, part)?.lengthMm : undefined;
                  setLengthMm(String(originalLength ?? 6000));
                  setPendingSnap(null);
                  setSnapSourcePort('');
                  setCoordinates(empty);
                }}
              >
                <option value="">Choose a prepared component</option>
                {activeCatalogue.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.manufacturer} — {item.partNumber} · CAD revision {item.cadRevision}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {sourcePorts.length ? (
            <section aria-label="Connector snap" className={styles.group}>
              <Subtitle2 as="h4">Connector snap</Subtitle2>
              <Caption1>
                {!visibleInstances.some((instance) => instance.id !== editingId)
                  ? 'Place another component in this selection before snapping.'
                  : !target
                    ? 'Choose a saved component and both connectors.'
                    : !targetPorts.length
                      ? 'This target has no verified connectors. Choose a different component.'
                      : pendingSnap
                        ? 'Snap calculated. Save the position to create the connection.'
                        : 'Select matching connectors and snap before saving the position.'}
              </Caption1>
              <Field label="Snap to placed component">
                <select
                  aria-label="Snap target"
                  value={snapTarget}
                  onChange={(event) => {
                    setPendingSnap(null);
                    setSnapTarget(event.target.value);
                    setSnapTargetPort('');
                  }}
                  disabled={busy}
                >
                  <option value="">Choose target</option>
                  {visibleInstances
                    .filter((instance) => instance.id !== editingId)
                    .map((instance) => (
                      <option key={instance.id} value={instance.id}>
                        {instance.manufacturer} {instance.partNumber} — {instance.id.slice(0, 8)}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Target connector">
                <select
                  aria-label="Target connector"
                  value={snapTargetPort}
                  onChange={(event) => {
                    setPendingSnap(null);
                    setSnapTargetPort(event.target.value);
                  }}
                  disabled={busy}
                >
                  <option value="">Choose port</option>
                  {targetPorts.map((port) => (
                    <option key={port.id} value={port.id}>
                      {port.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="New component connector">
                <select
                  aria-label="Source connector"
                  value={snapSourcePort}
                  onChange={(event) => {
                    setPendingSnap(null);
                    setSnapSourcePort(event.target.value);
                  }}
                  disabled={busy}
                >
                  <option value="">Choose port</option>
                  {sourcePorts.map((port) => (
                    <option key={port.id} value={port.id}>
                      {port.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Button
                type="button"
                disabled={busy || !target || !snapTargetPort || !snapSourcePort || editingConnected}
                onClick={snap}
              >
                Snap to connector
              </Button>
            </section>
          ) : chosenPart ? (
            <Caption1 block>
              Connector snap is unavailable for this STEP revision: no verified connector positions
              are registered. Choose a supported component or place this part using 3D picking.
            </Caption1>
          ) : null}
          <section aria-label="Position and rotation" className={styles.group}>
            <Subtitle2 as="h4">Position and rotation</Subtitle2>
            <Button
              type="button"
              disabled={busy || !selectedId}
              onClick={() => {
                void pickPosition();
              }}
            >
              Pick position in 3D model
            </Button>
            <div aria-label="Axis movement controls">
              <Field label="Move step (mm)">
                <Input
                  type="number"
                  min="0.1"
                  max="10000"
                  step="any"
                  aria-label="Move step mm"
                  value={moveStepMm}
                  disabled={busy}
                  onChange={(_, data) => setMoveStepMm(data.value)}
                />
              </Field>
              {(['x', 'y', 'z'] as const).map((axis) => (
                <div key={axis}>
                  <Button type="button" disabled={busy} onClick={() => nudge(axis, -1)}>
                    {axis.toUpperCase()} −
                  </Button>
                  <Button type="button" disabled={busy} onClick={() => nudge(axis, 1)}>
                    {axis.toUpperCase()} +
                  </Button>
                </div>
              ))}
            </div>
            <section aria-label="Local axis rotation controls">
              <Caption1>
                X/Y/Z move in model space. Local x/y/z rotate about the selected point, which stays
                fixed. Save to apply in 3D.
              </Caption1>
              <Field label="Rotation point">
                <select
                  aria-label="Rotation point"
                  value={rotationPivot}
                  disabled={busy || editingConnected}
                  onChange={(event) =>
                    setRotationPivot(event.target.value as 'start' | 'center' | 'end')
                  }
                >
                  <option value="start" disabled={!startPivot}>
                    Start
                  </option>
                  <option value="center" disabled={!centerPivot}>
                    Center
                  </option>
                  <option value="end" disabled={!endPivot}>
                    End
                  </option>
                </select>
              </Field>
              {editingConnected ? (
                <Caption1>Disconnect this component before rotating it.</Caption1>
              ) : selectedId && !pivotPoint ? (
                <Caption1>
                  {startPivot || centerPivot || endPivot
                    ? 'Choose an available rotation point to enable local rotation.'
                    : 'Local rotation needs a verified connector or a measured mesh centre.'}
                </Caption1>
              ) : null}
              <Field label="Rotation step (degrees)">
                <Input
                  type="number"
                  min="0.1"
                  max="360"
                  step="any"
                  aria-label="Rotation step degrees"
                  value={rotateStepDegrees}
                  disabled={busy || editingConnected}
                  onChange={(_, data) => setRotateStepDegrees(data.value)}
                />
              </Field>
              {(['x', 'y', 'z'] as const).map((axis) => (
                <div key={axis}>
                  <Button
                    type="button"
                    disabled={busy || editingConnected || !selectedId || !pivotPoint}
                    onClick={() => rotateLocal(axis, -1)}
                  >
                    Local {axis} −
                  </Button>
                  <Button
                    type="button"
                    disabled={busy || editingConnected || !selectedId || !pivotPoint}
                    onClick={() => rotateLocal(axis, 1)}
                  >
                    Local {axis} +
                  </Button>
                </div>
              ))}
              {canSetLength ? (
                <Button
                  type="button"
                  disabled={busy || editingConnected || !pivotPoint}
                  onClick={() => {
                    try {
                      orient({ x: 0, y: 0, z: 0, w: 1 });
                    } catch {
                      setNotice('Enter finite coordinates and rotation angles.');
                      return;
                    }
                    setNotice(
                      'Straight length aligned vertically with model Z. Save to apply in 3D.',
                    );
                  }}
                >
                  Vertical (model Z)
                </Button>
              ) : null}
            </section>
          </section>
          <form
            className={styles.group}
            onSubmit={(event) => {
              void save(event);
            }}
            aria-label="Save component position"
          >
            <Subtitle2 as="h4">Geometry checks</Subtitle2>
            <Caption1>
              Check the model coordinates and orientation against reference points. Verify fit and clearance in 3D.
            </Caption1>
            <Field
              label="Length (mm)"
              validationState={canSetLength && !validLength ? 'error' : 'none'}
              validationMessage={canSetLength && !validLength ? `Enter 1–${stockLengthMm} mm.` : undefined}
              hint={
                editingConnected && canSetLength
                  ? 'Disconnect this component before changing its length.'
                  : canSetLength
                    ? `Original piece: ${stockLengthMm} mm. Shorter pieces are cut without stretching the profile or rungs.`
                    : 'Choose a straight component with measured STEP dimensions to set a cut length. Fittings keep their original dimensions.'
              }
            >
              <Input
                aria-label="Length (mm)"
                type="number"
                min={1}
                max={stockLengthMm}
                step="any"
                value={canSetLength ? lengthMm : ''}
                disabled={busy || !canSetLength || editingConnected}
                placeholder="Original STEP"
                onChange={(_, data) => {
                  setLengthMm(data.value);
                  setPendingSnap(null);
                }}
              />
            </Field>
            <div className={styles.axes}>
              {(['x', 'y', 'z', 'rx', 'ry', 'rz'] as const).map((axis) => (
                <Field
                  key={axis}
                  validationMessage={coordinateErrors.some((item) => item === axis)
                    ? 'Enter a value between −1,000,000,000 and 1,000,000,000 mm.'
                    : undefined}
                  label={
                    ['x', 'y', 'z'].includes(axis)
                      ? `${axis.toUpperCase()} (mm)`
                      : `Orientation ${axis.slice(1).toUpperCase()} (degrees)`
                  }
                >
                  <Input
                    type="number"
                    step="any"
                    aria-label={axis}
                    value={coordinates[axis]}
                    readOnly={axis.startsWith('r')}
                    disabled={busy || (editingConnected && axis.startsWith('r'))}
                    onChange={(_, data) => {
                      setPendingSnap(null);
                      setCoordinates((old) => ({ ...old, [axis]: data.value }));
                    }}
                  />
                </Field>
              ))}
            </div>
            {placementBlocker && <Caption1 block>{placementBlocker}</Caption1>}
            <Button type="submit" appearance="primary" disabled={busy || Boolean(placementBlocker)}>
              {editing ? 'Update saved position' : 'Save new component'}
            </Button>
            {!managedCreation || newTrayMode ? (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingId('');
                  setPendingSnap(null);
                  setCoordinates(empty);
                }}
              >
                New position
              </Button>
            ) : null}
          </form>
        </fieldset>
      ) : null}
      <div role="status" aria-live="polite">
        <Body1>{notice}</Body1>
      </div>
      {editing && (editingRoute?.status === 'published' ? (
        <Caption1 block>To replace this section, open a revision draft of {editingRoute.name} and select the section there.</Caption1>
      ) : (
        <fieldset disabled={busy || routeBusy || externalBusy || routeDirty}>
          <legend>Replace {editing.manufacturer} {editing.partNumber}</legend>
          <Field label="Replacement component">
            <select aria-label="Replacement component" value={replacementAsset}
              onChange={event => setReplacementAsset(event.target.value)}>
              <option value="">Choose a replacement from Materials</option>
              {replacements.map(part => (
                <option key={part.id} value={part.latestAssetId!}>
                  {part.manufacturer} · {part.familyName} · {part.partNumber}
                  {part.widthMm && part.heightMm ? ` · ${part.widthMm} × ${part.heightMm} mm` : ''} · CAD revision {part.latestRevision}
                </option>
              ))}
            </select>
          </Field>
          {!replacements.length && <Caption1 block>No matching part has an active STEP revision in Materials.</Caption1>}
          <Button type="button" disabled={!replacementAsset} onClick={() => void replaceSection()}>
            Replace section
          </Button>
        </fieldset>
      ))}

      {designId && onColor ? (
        <CadRoutesPanel
          projectId={projectId}
          designId={designId}
          token={token}
          onSelectionChange={selectRoute}
          onRoutesChange={setRouteGroups}
          onMetadataChanged={async () => {
            await reload();
          }}
          onDirtyChange={setRouteDirty}
          onBusyChange={setRouteBusy}
          resetKey={newTrayEpoch}
          updatedRoute={updatedRoute}
          onSectionVisibility={changeSectionVisibility}
          hiddenSectionIds={hiddenSectionIds}
          memberScopeIds={managedCreation ? visibleIds : undefined}
          newDraftInstanceIds={newDraftInstanceIds}
          connectionKey={revisionId ? connections
            .filter((link) => visibleIds.includes(link.sourceInstanceId) || visibleIds.includes(link.targetInstanceId))
            .map((link) => link.id).join(',') : undefined}
          onNewRoute={onNewTray}
          externalBusy={busy || externalBusy}
          creationActive={newTrayMode}
          instances={instances}
          displayedIds={displayedIds}
          onColor={onColor}
          onTraysChanged={onTraysChanged}
          onConnectionsChanged={async () => {
            await reload();
          }}
          onGeometryChanged={async () => {
            setEditingId('');
            setPendingSnap(null);
            setCoordinates(empty);
            await reload();
          }}
        />
      ) : null}
      <section aria-label="Component connections" className={styles.group}>
        <Subtitle2 as="h4">Component connections</Subtitle2>
        <Caption1>
          {visibleConnections.length
            ? `Saved links in this selection · ${visibleConnections.length}`
            : 'No saved links between components in this selection.'}
        </Caption1>
        <ul aria-label="Saved connector relationships" className={styles.list}>
          {visibleConnections.map((connection) => (
            <li key={connection.id}>
              <Caption1 block>
                {instanceLabels.get(connection.sourceInstanceId) ?? connection.sourceInstanceId} ↔{' '}
                {instanceLabels.get(connection.targetInstanceId) ?? connection.targetInstanceId}
              </Caption1>
              <Button
                appearance="subtle"
                disabled={busy || routeBusy || externalBusy}
                onClick={() => {
                  void disconnect(connection.id);
                }}
              >
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <fieldset
        aria-label="CAD exports"
        className={styles.group}
        disabled={busy || routeBusy || externalBusy}
        style={{ borderInline: 0, borderBottom: 0, paddingInline: 0, margin: 0 }}
      >
        <Subtitle2 as="h4">CAD exports</Subtitle2>
        <Caption1>Exports use saved placements and saved route membership.</Caption1>
        {!selectedRoute ? (
          <Caption1>Select a saved route to export one tray.</Caption1>
        ) : revisionId ? (
          <Caption1>Revision drafts cannot be exported individually. Select the published route.</Caption1>
        ) : routeDirty ? (
          <Caption1>Save route changes before exporting the selected tray.</Caption1>
        ) : null}
        <Button
          disabled={!designId || !selectedRoute || Boolean(revisionId) || routeDirty}
          onClick={() => {
            void download('assembly.step', 'selected');
          }}
        >
          Export selected tray STEP
        </Button>
        <Button
          disabled={!designId || !selectedRoute || Boolean(revisionId) || routeDirty}
          onClick={() => {
            void download('materials.csv', 'selected');
          }}
        >
          Export selected tray materials list
        </Button>
        <Button
          disabled={!designId || !instances.length}
          onClick={() => {
            void download('assembly.step', 'all');
          }}
        >
          Export all STEP
        </Button>
        <Button
          disabled={!designId || !instances.length}
          onClick={() => {
            void download('materials.csv', 'all');
          }}
        >
          Export all materials list
        </Button>
      </fieldset>
    </section>
  );
}
