import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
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
  Title3,
  tokens,
} from '@fluentui/react-components';
import { Flowchart20Regular, TableSimple20Regular } from '@fluentui/react-icons';
import { getApiBaseUrl } from '@/api/http';
import { useToast } from '@/context/ToastContext';
import { useProjectTrayPurposes } from '@/hooks/useProjectTrayPurposes';
import { cadRouteGroupInputSchema, type CadRouteGroup } from '../../../shared/cadRouteGroups';

type AssociationTray = { id: string; name: string; purpose: string | null; type: string | null; lengthMm: number | null; available: boolean };
type TrayProfileReview = {
  scope: string;
  reviewToken: string;
  purpose: string;
  previousPurpose: string;
  real: { trayType: string; widthMm: number; heightMm: number };
  step: { trayType: string; widthMm: number; heightMm: number };
};

type Instance = {
  id: string;
  partNumber: string;
  revision: number;
  xMm: number;
  yMm: number;
  zMm: number;
  lengthMm?: number | null;
};
type Props = {
  projectId: string;
  designId: string;
  token: string;
  instances: Instance[];
  displayedIds: string[];
  onColor: (id: string, color: string) => Promise<void>;
  onTraysChanged?: () => Promise<void>;
  onMetadataChanged?: () => Promise<void>;
  onGeometryChanged?: () => Promise<void>;
  onConnectionsChanged?: () => Promise<void>;
  onSelectionChange?: (route: CadRouteGroup | null) => void;
  onRoutesChange?: (routes: CadRouteGroup[]) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onNewRoute?: () => void;
  resetKey?: number;
  memberScopeIds?: string[];
  newDraftInstanceIds?: string[];
  externalBusy?: boolean;
  connectionKey?: string;
  creationActive?: boolean;
  updatedRoute?: CadRouteGroup;
  onSectionVisibility?: (id: string, visible: boolean) => Promise<void>;
  hiddenSectionIds?: string[];
};
type AutoAttachment = {
  instanceId: string;
  portName: 'start' | 'end' | 'branch';
  targetObjectRevisionId: string;
  targetPortIndex: number;
  targetRouteCode?: string;
  targetPointMetres?: number[];
  gapMm?: number;
};
type AutomaticPoints = {
  status:
    | 'incomplete'
    | 'network-required'
    | 'aligned'
    | 'alignment-required'
    | 'ambiguous'
    | 'unavailable';
  attachments: AutoAttachment[];
  diagnostics?: {
    message?: string;
    logicalTransitions?: {
      sourceInstanceId: string;
      sourcePortName: string;
      targetInstanceId: string;
      targetPortName: string;
      gapMm: number;
    }[];
    nearestGaps?: {
      sourceInstanceId: string;
      sourcePortName: string;
      targetInstanceId: string;
      targetPortName: string;
      gapMm: number;
      aligned: boolean;
      orientationAligned?: boolean;
    }[];
  };
};
const empty = { name: '', color: '#3B82F6', purpose: '' };
const routeLabel = (route: CadRouteGroup) => route.revisionOfRouteName ?? route.name;

const useRouteStyles = makeStyles({
  panel: {
    display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalS,
    minWidth: 0, overflowWrap: 'anywhere',
    '& > button': { alignSelf: 'flex-start' },
    '& form, & fieldset': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: tokens.spacingVerticalS, minWidth: 0 },
    '& fieldset': { margin: 0, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusMedium },
    '& select, & button': { maxWidth: '100%', whiteSpace: 'normal' },
    '& ul': { marginBlock: 0, paddingInlineStart: tokens.spacingHorizontalL },
    '& > ul': { listStyleType: 'none', padding: 0 },
    '& > ul > li': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginBottom: tokens.spacingVerticalXS },
    '& > ul > li > button': { textAlign: 'left', justifyContent: 'flex-start' },
  },
  heading: {
    paddingTop: tokens.spacingVerticalM, margin: 0,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  summary: {
    padding: tokens.spacingVerticalS, borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3, fontVariantNumeric: 'tabular-nums',
  },
});

const alignmentAdvice: Record<AutomaticPoints['status'], string> = {
  incomplete: 'Review the component ends and gaps before aligning.',
  'network-required': 'Prepare the Path Finder network to find alignment points.',
  aligned: 'The detected ends already line up with the network.',
  'alignment-required': 'Review the gaps before moving the whole route.',
  ambiguous: 'Several points match. Check the end positions and run the connection check again.',
  unavailable: 'No alignment point is available. Check the end profiles and orientations.',
};

const recovery: Record<string, string> = {
  STALE_CAD_ROUTE: 'Another change was saved. Refresh routes and review the latest revision before retrying.',
  CAD_DESIGN_CONFLICT: 'Refresh routes and check the current design before retrying.',
  CAD_ROUTE_TAG_OR_MEMBER_CONFLICT: 'Choose a unique route name and check which route owns each component.',
  CAD_ROUTE_MEMBERSHIP_CONFLICT: 'Refresh routes and select components still available in this design.',
  CAD_ROUTE_MEMBERS_NOT_IN_DESIGN: 'Reload the active design and select its components.',
  CAD_ROUTE_PUBLISHED: 'Open a revision draft before changing published geometry.',
  CAD_ROUTE_MEMBER_LIMIT: 'Select at most 200 components for one route.',
  CAD_ROUTE_NOT_FOUND: 'Refresh routes and select an existing route.',
  INACTIVE_DESIGN: 'Reopen the active project model to continue.',
};

type RevisionReview = {
  reviewToken: string;
  trayProfile?: { trayType: string; widthMm: number; heightMm: number };
  cables: { id: string; tag: string; needsRecalculation: boolean; reason: string }[];
};

export function CadRoutesPanel({
  projectId,
  designId,
  token,
  instances,
  displayedIds,
  onColor,
  onGeometryChanged,
  onConnectionsChanged,
  onTraysChanged,
  onMetadataChanged,
  onSelectionChange,
  onRoutesChange,
  onDirtyChange,
  onBusyChange,
  onNewRoute,
  resetKey = 0,
  memberScopeIds,
  newDraftInstanceIds,
  externalBusy = false,
  connectionKey,
  creationActive = false,
  updatedRoute,
  onSectionVisibility,
  hiddenSectionIds = [],
}: Props) {
  const styles = useRouteStyles();
  const { showToast } = useToast();
  const reportCommand = (
    title: string,
    body: string,
    intent: 'success' | 'error' | 'warning' = 'success',
  ) => {
    setMessage(body);
    showToast({ title, body, intent, ...(intent === 'success' ? {} : { timeout: 10000 }) });
  };
  const projectPurposes = useProjectTrayPurposes(projectId, token);
  const purposeOptions = projectPurposes.purposes
    .filter((purpose) => purpose.trayCount > 0)
    .map((purpose) => purpose.name);
  const [routes, setRoutes] = useState<CadRouteGroup[]>([]);
  const [networkRevision, setNetworkRevision] = useState<string | null>();
  const [addingExisting, setAddingExisting] = useState(false);
  const [existingId, setExistingId] = useState('');
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [fields, setFields] = useState(empty);
  const [members, setMembers] = useState<string[]>([]);
  const memberSelectionEpoch = useRef(0);
  const selectedMembershipRoute = useRef('');
  const [profileReview, setProfileReview] = useState<TrayProfileReview | null>(null);
  const [profileEdit, setProfileEdit] = useState({ trayType: '', widthMm: '', heightMm: '', purpose: '' });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [removeCandidate, setRemoveCandidate] = useState<CadRouteGroup | null>(null);
  const [discardRevisionOpen, setDiscardRevisionOpen] = useState(false);
  const [revisionReview, setRevisionReview] = useState<RevisionReview | null>(null);
  const revisionReviewSection = useRef<HTMLElement>(null);
  const [automaticPoints, setAutomaticPoints] = useState<AutomaticPoints | null>(null);
  const [automaticLoading, setAutomaticLoading] = useState(false);
  const [attachmentMessage, setAttachmentMessage] = useState('');
  const [routingError, setRoutingError] = useState<{ routeId: string; message: string } | null>(null);
  const colors = useRef(new Map<string, string>());
  const selected = routes.find((route) => route.id === selectedId);
  const [associationRoute, setAssociationRoute] = useState('');
  const [associationSearch, setAssociationSearch] = useState('');
  const [associationChoice, setAssociationChoice] = useState('');
  const [associationTrays, setAssociationTrays] = useState<AssociationTray[]>([]);
  const [associationLoading, setAssociationLoading] = useState(false);
  const [associationError, setAssociationError] = useState('');
  const associationOpen = Boolean(selected && associationRoute === selected.id && !selected.exportedTrayId);
  const isRevision = Boolean(selected?.revisionOfRouteId);
  const openRevision = selected && routes.find((route) => route.revisionOfRouteId === selected.id);
  const availableSections = instances.filter((instance) => {
    if (selected?.instanceIds.includes(instance.id)) return false;
    const source = routes.find((route) => route.instanceIds.includes(instance.id));
    const reserved = routes.find((route) => route.revisionInstanceIds?.includes(instance.id));
    return (
      (!reserved || reserved.id === selected?.id) &&
      (!source?.revisionOfRouteId || source.id === selected?.id) &&
      (!isRevision || !source)
    );
  });
  useEffect(() => {
    if (!updatedRoute) return;
    setRoutes((old) => old.map((route) => (route.id === updatedRoute.id ? updatedRoute : route)));
    memberSelectionEpoch.current++;
    selectedMembershipRoute.current = updatedRoute.id;
    setSelectedId(updatedRoute.id);
    setFields({
      name: updatedRoute.name,
      color: updatedRoute.color,
      purpose: updatedRoute.purpose,
    });
    setMembers(updatedRoute.instanceIds);
  }, [updatedRoute]);
  const geometryKey = instances
    .filter((instance) => selected?.instanceIds.includes(instance.id))
    .map((instance) => `${instance.id}:${instance.revision}`)
    .join(',');
  useEffect(() => {
    setRevisionReview(null);
  }, [selectedId, selected?.revision, geometryKey, connectionKey]);
  useEffect(() => {
    if (revisionReview) revisionReviewSection.current?.focus();
  }, [revisionReview]);
  const pointsReady = Boolean(
    automaticPoints?.attachments.length &&
      ['aligned', 'alignment-required'].includes(automaticPoints.status),
  );
  const unsavedChanges = Boolean(
    selected &&
      (selected.name !== fields.name.trim() ||
        selected.color !== fields.color.toUpperCase() ||
        selected.purpose !== fields.purpose.trim() ||
        JSON.stringify([...selected.instanceIds].sort()) !== JSON.stringify([...members].sort())),
  );
  useEffect(() => {
    onRoutesChange?.(routes);
  }, [routes, onRoutesChange]);
  useEffect(() => {
    onDirtyChange?.(unsavedChanges);
  }, [unsavedChanges, onDirtyChange]);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    memberSelectionEpoch.current++;
    selectedMembershipRoute.current = '';
    setAddingExisting(false);
    setExistingId('');
    setSelectedId('');
    setFields(empty);
    setMembers([]);
    setMessage('');
    setRevisionReview(null);
    setDiscardRevisionOpen(false);
  }, [resetKey]);
  useEffect(() => {
    if (!selectedId && newDraftInstanceIds) {
      const epoch = memberSelectionEpoch.current;
      setMembers((old) => {
        // React can replay this draft updater after a saved route is selected.
        // A later selection must retain its authoritative saved membership.
        if (selectedMembershipRoute.current || epoch !== memberSelectionEpoch.current) return old;
        return [
          ...new Set([
            ...old.filter((id) => !memberScopeIds || memberScopeIds.includes(id)),
            ...newDraftInstanceIds.filter((id) => !memberScopeIds || memberScopeIds.includes(id)),
          ]),
        ];
      });
    }
  }, [selectedId, newDraftInstanceIds, memberScopeIds]);
  const base = `${getApiBaseUrl()}/api/projects/${projectId}/cad-design/designs/${designId}/routes`;
  const request = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const response = await fetch(base + path, {
        ...init,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...init.headers },
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || error.message || error.code || `HTTP ${response.status}`);
      }
      return response;
    },
    [base, token],
  );
  useEffect(() => {
    if (!associationOpen) return;
    const controller = new AbortController();
    setAssociationLoading(true);
    setAssociationError('');
    const timeout = setTimeout(() => {
      void request(`/${associationRoute}/associate-tray?search=${encodeURIComponent(associationSearch)}`, { signal: controller.signal })
        .then(response => response.json())
        .then(data => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(data.trays)) throw new Error('Cannot read the project Trays list.');
          setAssociationTrays(data.trays);
        })
        .catch(error => {
          if (!controller.signal.aborted) setAssociationError(error.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setAssociationLoading(false);
        });
    }, 180);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [associationOpen, associationRoute, associationSearch, request]);
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const data = await (await request('', { signal })).json();
      if (!Array.isArray(data.routes)) throw new Error('Cannot read saved routes.');
      const savedRoutes: CadRouteGroup[] = data.routes;
      if (!signal?.aborted) {
        setRoutes(savedRoutes);
        setNetworkRevision(data.networkRevision === null || typeof data.networkRevision === 'string'
          ? data.networkRevision : undefined);
      }
      return savedRoutes;
    },
    [request],
  );
  useEffect(() => {
    memberSelectionEpoch.current++;
    selectedMembershipRoute.current = '';
    const controller = new AbortController();
    setRoutes([]);
    setNetworkRevision(undefined);
    setRoutingError(null);
    setMessage('');
    setSelectedId('');
    setFields(empty);
    setMembers([]);
    setRevisionReview(null);
    setDiscardRevisionOpen(false);
    setLoading(true);
    colors.current.clear();
    void reload(controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted) setMessage(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    setAutomaticPoints(null);
    setAttachmentMessage('');
    setAutomaticLoading(false);
    if (!selected || selected.status !== 'draft' || selected.revisionOfRouteId) return;
    const controller = new AbortController();
    setAutomaticLoading(true);
    void request(`/${selected.id}/auto-attachments`, { signal: controller.signal })
      .then((response) => response.json())
      .then((data) => {
        if (!Array.isArray(data.attachments) || typeof data.status !== 'string')
          throw new Error('Automatic connection points are unavailable.');
        if (!controller.signal.aborted) setAutomaticPoints(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setAttachmentMessage(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setAutomaticLoading(false);
      });
    return () => controller.abort();
  }, [request, selected, geometryKey, connectionKey]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const instance of instances) {
        if (cancelled || !displayedIds.includes(instance.id)) continue;
        const color =
          routes.find((route) => route.instanceIds.includes(instance.id))?.color ?? '#D9AB33';
        const identity = `${color}:${instance.revision}`;
        if (colors.current.get(instance.id) === identity) continue;
        try {
          await onColor(instance.id, color);
          if (!cancelled) colors.current.set(instance.id, identity);
        } catch (error) {
          if (!cancelled)
            setMessage(
              `Route colour: ${error instanceof Error ? error.message : 'Display failed.'}`,
            );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [routes, instances, displayedIds, onColor]);
  const edit = (route: CadRouteGroup) => {
    setAddingExisting(false);
    setExistingId('');
    memberSelectionEpoch.current++;
    selectedMembershipRoute.current = route.id;
    setSelectedId(route.id);
    setFields({ name: route.name, color: route.color, purpose: route.purpose });
    setMembers(route.instanceIds);
    setMessage('');
    setRevisionReview(null);
    onSelectionChange?.(route);
  };
  const toggleRoute = (route: CadRouteGroup) => {
    if (selectedId !== route.id) {
      edit(route);
      return;
    }
    memberSelectionEpoch.current++;
    selectedMembershipRoute.current = '';
    setSelectedId('');
    setFields(empty);
    setMembers([]);
    setAddingExisting(false);
    setExistingId('');
    setMessage('');
    setRevisionReview(null);
    onSelectionChange?.(null);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || externalBusy || loading || openRevision) return;
    const legacyTag =
      selected &&
      selected.name === fields.name.trim() &&
      selected.tag !== selected.name.trim().toUpperCase()
        ? selected.tag
        : undefined;
    const parsed = cadRouteGroupInputSchema.safeParse({
      ...fields,
      instanceIds: members,
      ...(legacyTag ? { tag: legacyTag } : {}),
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      const issue = field === 'instanceIds'
        ? 'Select between 1 and 200 distinct components for this route.'
        : field === 'color' ? 'Enter a route colour as six hex digits after #.'
        : field === 'purpose' ? 'Choose a project tray purpose.'
        : 'Enter a route name starting with a letter or digit. Only letters, digits, dot, dash and underscore are allowed. SECONDARY is reserved.';
      const target = field === 'instanceIds' ? 'input[type="checkbox"]:not(:disabled)'
        : field === 'color' ? '[aria-label="Route colour hex"]'
        : field === 'purpose' ? 'select' : '[aria-label="Route name"]';
      event.currentTarget.querySelector<HTMLElement>(target)?.focus();
      reportCommand(
        'Cannot save route',
        issue,
        'warning',
      );
      return;
    }
    if (
      !isRevision && selected?.status !== 'published' &&
      (projectPurposes.loading || projectPurposes.error || !purposeOptions.includes(fields.purpose))
    ) {
      reportCommand(
        'Cannot save route',
        'Choose a purpose available in this project before saving.',
        'warning',
      );
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const data = await (
        await request(selected ? `/${selected.id}` : '', {
          method: selected ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: parsed.data.name,
            color: parsed.data.color,
            purpose: parsed.data.purpose,
            instanceIds: parsed.data.instanceIds,
            ...(legacyTag ? { tag: legacyTag } : {}),
            ...(selected ? { expectedRevision: selected.revision } : {}),
          }),
        })
      ).json();
      if (isRevision) {
        setRoutes(old => old.map(route => route.id === data.route.id ? data.route : route));
        edit(data.route);
        try {
          await onMetadataChanged?.();
        } catch {
          reportCommand('Revision draft saved', 'Your changes were saved. Reopen the panel to refresh the component display.', 'warning');
          return;
        }
        reportCommand('Revision draft saved', 'The published route and routing network were not changed.');
        return;
      }
      try {
        const savedRoutes = await reload();
        edit(savedRoutes.find(route => route.id === data.route.id) ?? data.route);
        await onMetadataChanged?.();
        if (selected) await onTraysChanged?.();
      } catch {
        reportCommand('Route saved', 'The route was saved. Refresh routes and Trays before making another change.', 'warning');
        return;
      }
      reportCommand('Route saved', 'Route saved. Its colour is applied to all member components.');
    } catch (error) {
      reportCommand(
        'Cannot save route',
        error instanceof Error ? error.message : 'Cannot save route.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  const addExisting = async () => {
    if (
      !selected ||
      selected.status !== 'draft' ||
      busy ||
      externalBusy ||
      unsavedChanges ||
      !availableSections.some((instance) => instance.id === existingId)
    )
      return;
    const source = routes.find((route) => route.instanceIds.includes(existingId));
    if (source?.status === 'published' || source?.revisionOfRouteId || (isRevision && source)) return;
    setBusy(true);
    try {
      await onSectionVisibility?.(existingId, true);
      const data = await (
        await request(source ? `/${selected.id}/sections` : `/${selected.id}`, {
          method: source ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            source
              ? {
                  instanceId: existingId,
                  expectedRevision: selected.revision,
                  sourceRouteId: source.id,
                  expectedSourceRevision: source.revision,
                }
              : {
                  name: selected.name,
                  tag: selected.tag,
                  color: selected.color,
                  purpose: selected.purpose,
                  instanceIds: [...new Set([...selected.instanceIds, existingId])],
                  expectedRevision: selected.revision,
                },
          ),
        })
      ).json();
      if (source) await reload();
      else
        setRoutes((old) => old.map((route) => (route.id === data.route.id ? data.route : route)));
      edit(data.route);
      await onMetadataChanged?.();
      try {
        await onTraysChanged?.();
      } catch {
        reportCommand(
          'Section added',
          'Section assignment and Trays entries saved. The Trays display could not be reloaded; reopen the project to see the updated entries.',
          'warning',
        );
        return;
      }
      reportCommand(
        'Section added',
        source
          ? `Section moved from ${routeLabel(source)} to ${routeLabel(data.route)}.`
          : `Section added to ${routeLabel(data.route)}.`,
      );
    } catch (error) {
      reportCommand(
        'Cannot add section',
        error instanceof Error ? error.message : 'Cannot add section.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  const networkAction = async (action: 'publish' | 'withdraw' | 'align') => {
    if (!selected || busy || externalBusy || unsavedChanges || isRevision || openRevision) return;
    const attachments = (automaticPoints?.attachments ?? []).map(
      ({ instanceId, portName, targetObjectRevisionId, targetPortIndex }) => ({
        instanceId,
        portName,
        targetObjectRevisionId,
        targetPortIndex,
      }),
    );
    if (action === 'align' && !pointsReady) {
      reportCommand(
        'Cannot align route',
        'Find compatible automatic connection points before continuing.',
        'warning',
      );
      return;
    }
    setRoutingError(null);
    setBusy(true);
    setMessage('');
    try {
      await request(`/${selected.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedRevision: selected.revision,
          ...(action === 'publish'
            ? { schemaVersion: 'wfc.cad.route-publication.write.v3' }
            : action === 'align'
              ? { attachment: attachments[0] }
              : {}),
        }),
      });
      try {
        const fresh = (await reload()).find(route => route.id === selected.id);
        if (fresh) edit(fresh);
        if (action === 'align') await onGeometryChanged?.();
        else await onTraysChanged?.();
      } catch {
        reportCommand(action === 'publish' ? 'Route published' : action === 'withdraw' ? 'Route withdrawn' : 'Route aligned',
          'The change was saved. Refresh routes and Trays to see the latest state.', 'warning');
        return;
      }
      reportCommand(
        action === 'publish'
          ? 'Route added to routing network'
          : action === 'align'
            ? 'Route aligned'
            : 'Route withdrawn',
        action === 'publish'
          ? 'Route added to the routing network.'
          : action === 'align'
            ? 'Whole route aligned and saved. Its internal connections, lengths and STEP revisions are preserved. Connection points are selected automatically again.'
            : 'Route withdrawn from the routing network.',
      );
    } catch (error) {
      const body = error instanceof Error ? error.message : 'Network publication failed.';
      if (action === 'align') {
        reportCommand('Routing network command failed', body, 'error');
      } else {
        setRoutingError({ routeId: selected.id, message: body });
        showToast({ title: 'Routing network command failed', body, intent: 'error', timeout: 10000 });
      }
    } finally {
      setBusy(false);
    }
  };
  const revisionAction = async (action: 'start' | 'review' | 'publish' | 'discard') => {
    if (!selected || busy || externalBusy || (action !== 'discard' && unsavedChanges)) return;
    if (action === 'start' && openRevision) {
      edit(openRevision);
      return;
    }
    if (action === 'publish' && !revisionReview) return;
    const parentId = selected.revisionOfRouteId;
    const path =
      action === 'review' ? '/revision/preview' :
      action === 'publish' ? '/revision/publish' : '/revision';
    setBusy(true);
    setMessage('');
    try {
      const response = await request(`/${selected.id}${path}`, {
        method: action === 'discard' ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedRevision: selected.revision,
          ...(action === 'publish' ? { reviewToken: revisionReview?.reviewToken } : {}),
        }),
      });
      if (action === 'review') {
        const result: RevisionReview = await response.json();
        if (typeof result.reviewToken !== 'string' || !Array.isArray(result.cables))
          throw new Error('Cannot read the cable impact review.');
        setRevisionReview(result);
        return;
      }
      const started: CadRouteGroup | undefined =
        action === 'start' ? (await response.json()).route : undefined;
      setRevisionReview(null);
      setDiscardRevisionOpen(false);
      try {
        const savedRoutes = await reload();
        const next = started ?? savedRoutes.find((route) => route.id === parentId);
        if (next) edit(next);
        await onGeometryChanged?.();
        if (action === 'publish') await onTraysChanged?.();
      } catch {
        const saved =
          action === 'start' ? 'Revision draft saved' :
          action === 'discard' ? 'Revision draft discarded' : 'Route revision published';
        reportCommand(
          saved,
          'The change was saved. Reopen the route panel to refresh the display.',
          'warning',
        );
        return;
      }
      if (action === 'start') {
        reportCommand(
          'Revision draft opened',
          'Edit the draft sections. The published route stays active during editing.',
        );
      } else if (action === 'publish') {
        reportCommand('Route revision published', 'The new geometry is active in the routing network.');
      } else {
        reportCommand('Revision draft discarded', 'The published route is still active.');
      }
    } catch (error) {
      reportCommand(
        'Route revision command failed',
        error instanceof Error ? error.message : 'Cannot update the route revision.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  const autoConnect = async () => {
    if (!selected || busy || externalBusy || unsavedChanges) return;
    setBusy(true);
    setMessage('');
    if (isRevision) setRevisionReview(null);
    try {
      const result = await (
        await request(`/${selected.id}/auto-connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedRevision: selected.revision,
            ...(isRevision ? { repairTransitions: true } : {}),
          }),
        })
      ).json();
      if (isRevision) {
        try {
          await Promise.all([onConnectionsChanged?.(), reload()]);
        } catch {
          reportCommand(
            'Connection points recalculated',
            'The check completed. Reopen the route panel to refresh the draft.',
            'warning',
          );
          return;
        }
        const replaced = result.routingTransitionsReplaced ?? 0;
        const created = (result.connectionsCreated ?? 0) + (result.routingTransitionsCreated ?? 0);
        reportCommand(
          'Connection points recalculated',
          `${replaced} outdated routing transitions replaced. ${created} connections saved. ${result.connected ? 'Review the revision to continue.' : result.diagnostics?.message ?? 'Some ends still need review.'}`,
          result.connected ? 'success' : 'warning',
        );
        return;
      }
      await onConnectionsChanged?.();
      await reload();
      reportCommand(
        'Connection points checked',
        `${result.connectionsCreated ?? 0} component connections and ${result.routingTransitionsCreated ?? 0} routing transitions saved automatically. ${result.connected ? 'The route is connected. Checking network connection points.' : 'Some ends need review: no unique nearby connection was found.'}`,
        result.connected ? 'success' : 'warning',
      );
    } catch (error) {
      reportCommand(
        isRevision ? 'Cannot recalculate connection points' : 'Cannot find connection points',
        error instanceof Error ? error.message : 'Cannot find automatic connections.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  const profileScope = JSON.stringify([projectId, designId, selected?.id, selected?.revision]);
  const reviewProfile = async (confirm: boolean) => {
    if (!selected || busy || externalBusy || unsavedChanges || (confirm && profileReview?.scope !== profileScope)) return;
    setBusy(true);
    try {
      const response = await request(`/${selected.id}/substitute-step`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: selected.revision,
          ...(confirm ? { reviewToken: profileReview!.reviewToken,
            ...(selected.substituteStep ? { profile: { ...profileEdit, widthMm: Number(profileEdit.widthMm), heightMm: Number(profileEdit.heightMm) } } : {}) } : {}) }),
      });
      const data = await response.json();
      if (confirm) {
        setProfileReview(null);
        const saved = (await reload()).find(route => route.id === selected.id);
        if (saved && selectedMembershipRoute.current === selected.id) edit(saved);
        await Promise.all([onTraysChanged?.(), projectPurposes.refresh()]);
        reportCommand('Substitute STEP geometry saved', `Routing uses the STEP geometry. Capacity uses the Trays profile for ${selected.name}.`);
      } else {
        setProfileReview({ ...data, scope: profileScope });
        setProfileEdit({ trayType: data.real.trayType, widthMm: String(data.real.widthMm),
          heightMm: String(data.real.heightMm), purpose: data.purpose ?? '' });
      }
    } catch (error) {
      setProfileReview(null);
      reportCommand('Cannot use substitute STEP geometry', error instanceof Error ? error.message : 'Refresh the route and try again.', 'error');
    } finally { setBusy(false); }
  };
  const associateTray = async () => {
    if (!selected || !associationOpen || !associationChoice || associationLoading || associationError || busy || externalBusy || unsavedChanges) return;
    setBusy(true);
    setAssociationError('');
    try {
      const result = await (await request(`/${selected.id}/associate-tray`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: selected.revision, trayId: associationChoice }),
      })).json();
      setAssociationRoute('');
      setRoutingError(null);
      setFields(old => ({ ...old, name: result.name, purpose: result.purpose }));
      try {
        const fresh = (await reload()).find(route => route.id === selected.id);
        if (fresh) edit(fresh);
        await onTraysChanged?.();
      } catch {
        reportCommand('Tray associated', 'The link was saved. Refresh routes and Trays to see the updated association.', 'warning');
        return;
      }
      reportCommand('Tray associated', `${result.name} now uses this CAD route. The existing Trays row was preserved.`);
    } catch (error) {
      setAssociationError(error instanceof Error ? error.message : 'Cannot associate this tray.');
    } finally { setBusy(false); }
  };
  const addToTraysList = async () => {
    if (!selected || busy || externalBusy || unsavedChanges) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await (
        await request(`/${selected.id}/trays-list`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedRevision: selected.revision }),
        })
      ).json();
      if (typeof result.lengthMm !== 'number' || !Number.isFinite(result.lengthMm))
        throw new Error('Cannot read the saved centreline length.');
      const trayId = result.trayId;
      if (result.associated) {
        setFields(old => ({ ...old, name: result.name, purpose: result.purpose }));
        setRoutingError(null);
        await reload();
        await onTraysChanged?.();
        reportCommand('Tray associated', `${result.name} now uses this CAD route. The existing Trays row was preserved.`);
        return;
      }
      if (typeof trayId === 'string') {
        setRoutes((old) =>
          old.map((route) =>
            route.id === selected.id ? { ...route, exportedTrayId: trayId } : route,
          ),
        );
      }
      await onTraysChanged?.();
      reportCommand(
        'Route added to trays list',
        `Added to trays list and assigned to saved geometry: ${selected.name}. Centreline length: ${(result.lengthMm / 1000).toFixed(3)} m.`,
      );
    } catch (error) {
      reportCommand(
        'Cannot add route to trays list',
        error instanceof Error ? error.message : 'Cannot add route to trays list.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  const removeGroup = async () => {
    if (!removeCandidate || busy || externalBusy) return;
    setBusy(true);
    try {
      await request(`/${removeCandidate.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: removeCandidate.revision }),
      });
      setRemoveCandidate(null);
      memberSelectionEpoch.current++;
      selectedMembershipRoute.current = '';
      setSelectedId('');
      setFields(empty);
      setMembers([]);
      onSelectionChange?.(null);
      await reload();
      await onMetadataChanged?.();
      reportCommand(
        'Route group removed',
        'Route group removed. Its individual components remain in the proposal.',
      );
    } catch (error) {
      reportCommand(
        'Cannot remove route group',
        error instanceof Error ? error.message : 'Cannot remove route group.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Saved CAD routes">
      <fieldset className={styles.panel} disabled={externalBusy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <Title3 as="h3" style={{ margin: 0 }}>Routing builder</Title3>
        <div className={styles.summary} aria-live="polite">
          {selected ? <strong>{routeLabel(selected)} · {isRevision ? 'Revision draft' :
            selected.status === 'published' ? 'Published route' : 'Draft'} v{selected.revision}</strong>
            : <strong>{creationActive || !onNewRoute ? 'New draft' : 'Select a route or start a new one'}</strong>}
          {unsavedChanges && <Caption1 block>Unsaved changes</Caption1>}
          <Caption1 block>{loading ? 'Reading network version…' : networkRevision === undefined
            ? 'Network version unavailable' : networkRevision === null
              ? 'No saved network for this model. Prepare it in Path Finder before publishing.'
              : `Last saved network version ${networkRevision}`}</Caption1>
        </div>
        <Subtitle2 as="h4" className={styles.heading}>Route selection</Subtitle2>
        <Button
          disabled={busy || loading}
          onClick={() => {
            setBusy(true);
            void Promise.all([reload(), projectPurposes.refresh()])
              .then(async () => {
                await onMetadataChanged?.();
                memberSelectionEpoch.current++;
                selectedMembershipRoute.current = '';
                setSelectedId('');
                setFields(empty);
                setMembers([]);
                onSelectionChange?.(null);
                reportCommand('Routes refreshed', 'Saved routes refreshed.');
              })
              .catch((error) =>
                reportCommand(
                  'Cannot refresh routes',
                  error instanceof Error ? error.message : 'Cannot refresh saved routes.',
                  'error',
                ),
              )
              .finally(() => setBusy(false));
          }}
        >
          Refresh routes
        </Button>
        {loading ? <Spinner size="tiny" label="Loading saved routes" /> : null}
        {busy ? <Spinner size="tiny" label="Saving route…" /> : null}
        <ul aria-label="Saved routes">
          {routes.map((route) => (
            <li key={route.id}>
              <Button
                disabled={busy}
                appearance={selectedId === route.id ? 'primary' : 'subtle'}
                aria-pressed={selectedId === route.id}
                onClick={() => toggleRoute(route)}
              >
                {routeLabel(route)} · {route.instanceIds.length} components ·{' '}
                {route.revisionOfRouteId ? 'revision draft' : route.status}
              </Button>
              <span
                aria-label={`Route colour ${route.color}`}
                style={{
                  backgroundColor: route.color,
                  display: 'inline-block',
                  width: 16,
                  height: 16,
                  marginLeft: 8,
                }}
              />
              <span
                style={{ display: 'inline-flex', gap: 8, marginLeft: 8, verticalAlign: 'middle' }}
              >
                {route.profileNeedsReview ? <span>Review Trays profile</span> : route.substituteStep ? (
                  <span
                    role="img"
                    aria-label="Trays profile assigned"
                    title="Trays profile assigned for capacity calculations"
                    style={{ color: tokens.colorPaletteGreenForeground1 }}
                  >
                    ✓
                  </span>
                ) : null}
                {route.projectTrayId || route.exportedTrayId ? (
                  <span role="img" aria-label="In Trays list" title="In Trays list">
                    <TableSimple20Regular aria-hidden />
                  </span>
                ) : null}
                {route.status === 'published' ? (
                  <span role="img" aria-label="In routing network" title="In routing network">
                    <Flowchart20Regular aria-hidden />
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {selected ? (
          <Button
            disabled={
              busy ||
              loading ||
              unsavedChanges ||
              selected.status !== 'draft' ||
              !availableSections.length
            }
            onClick={() => {
              setExistingId('');
              setAddingExisting(true);
            }}
          >
            Add existing section
          </Button>
        ) : null}
        {addingExisting ? (
          <section aria-label="Add existing section">
            <Caption1 block>Add existing section to {selected && routeLabel(selected)}</Caption1>
            <div>
              <Caption1>
                Toggle Show/Hide to identify a section in the 3D model. Sections assigned to another
                route will be moved to this route.
              </Caption1>
              <fieldset disabled={busy || visibilityBusy || externalBusy}>
                <legend>Available sections</legend>
                {availableSections.map((instance) => {
                  const source = routes.find((route) => route.instanceIds.includes(instance.id));
                  return (
                    <div key={instance.id}>
                      <label>
                        <input
                          type="radio"
                          name="existing-section"
                          value={instance.id}
                          checked={existingId === instance.id}
                          disabled={source?.status === 'published'}
                          onChange={() => setExistingId(instance.id)}
                        />
                        {instance.partNumber}
                        {instance.lengthMm != null ? ` · ${instance.lengthMm} mm` : ''} · X{' '}
                        {instance.xMm}, Y {instance.yMm}, Z {instance.zMm} mm
                        {source
                          ? ` · ${routeLabel(source)}${source.status === 'published' ? ' (withdraw from routing network before moving)' : selected ? ' → move to ' + routeLabel(selected) : ''}`
                          : ' · Unassigned'}
                      </label>
                      {onSectionVisibility ? (
                        <Button
                          aria-label={`${hiddenSectionIds.includes(instance.id) ? 'Show' : 'Hide'} section ${instance.id}`}
                          disabled={!displayedIds.includes(instance.id)}
                          onClick={() => {
                            setVisibilityBusy(true);
                            void onSectionVisibility(
                              instance.id,
                              hiddenSectionIds.includes(instance.id),
                            )
                              .then(() =>
                                reportCommand(
                                  'Section visibility updated',
                                  `Section ${instance.partNumber} ${hiddenSectionIds.includes(instance.id) ? 'shown' : 'hidden'}.`,
                                ),
                              )
                              .catch((error) =>
                                reportCommand(
                                  'Cannot change section visibility',
                                  error instanceof Error
                                    ? error.message
                                    : 'Cannot change section visibility.',
                                  'error',
                                ),
                              )
                              .finally(() => setVisibilityBusy(false));
                          }}
                        >
                          {hiddenSectionIds.includes(instance.id) ? 'Show' : 'Hide'}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </fieldset>
            </div>
            <div>
              <Button disabled={busy || visibilityBusy} onClick={() => setAddingExisting(false)}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                disabled={busy || visibilityBusy || externalBusy || !existingId}
                onClick={() => {
                  void addExisting();
                }}
              >
                Add section
              </Button>
            </div>
          </section>
        ) : null}
        {!onNewRoute || selected || creationActive ? (
          <form
            aria-label="Route details"
            onSubmit={(event) => {
              void save(event);
            }}
          >
            <Subtitle2 as="h4" className={styles.heading}>{selected?.status === 'published'
              ? 'Published route' : isRevision ? 'Revision draft' : 'Route draft'}</Subtitle2>
            <Caption1 block>{openRevision ? 'A revision is open. Open the revision draft to continue editing.'
              : selected?.status === 'published' ? 'Only colour can change here. Start a revision to edit geometry.'
              : 'Save the draft to keep these components together. Publishing is a separate step.'}</Caption1>
            <Field label="Route name">
              <Input
                aria-label="Route name"
                value={isRevision && selected ? routeLabel(selected) : fields.name}
                maxLength={200}
                disabled={busy || selected?.status === 'published' || isRevision}
                onChange={(_, data) =>
                  setFields((old) => ({ ...old, name: data.value.toUpperCase() }))
                }
              />
            </Field>
            <Field
              label="Route purpose"
              hint={
                projectPurposes.error ||
                (projectPurposes.loading
                  ? 'Loading project purposes…'
                  : purposeOptions.length === 0
                    ? 'No tray purposes are available in this project.'
                    : fields.purpose && !purposeOptions.includes(fields.purpose)
                      ? 'This saved purpose is unavailable in this project. Choose a current purpose.'
                      : undefined)
              }
            >
              <select
                aria-label="Route purpose"
                value={fields.purpose}
                disabled={
                  busy ||
                  projectPurposes.loading ||
                  Boolean(projectPurposes.error) ||
                  selected?.status === 'published' ||
                  isRevision
                }
                onChange={(event) => setFields((old) => ({ ...old, purpose: event.target.value }))}
              >
                <option value="">Choose purpose</option>
                {purposeOptions.map((purpose) => (
                  <option key={purpose} value={purpose}>
                    {purpose}
                  </option>
                ))}
                {fields.purpose && !purposeOptions.includes(fields.purpose) ? (
                  <option value={fields.purpose} disabled>
                    {fields.purpose} (unavailable in this project)
                  </option>
                ) : null}
              </select>
            </Field>
            <Field label="Route colour">
              <input
                aria-label="Route colour"
                type="color"
                value={fields.color}
                disabled={busy || Boolean(openRevision)}
                onInput={(event) => {
                  const value = event.currentTarget.value.toUpperCase();
                  setFields((old) => ({ ...old, color: value }));
                }}
                onChange={(event) =>
                  setFields((old) => ({ ...old, color: event.target.value.toUpperCase() }))
                }
              />
              <Input
                aria-label="Route colour hex"
                value={fields.color}
                maxLength={7}
                placeholder="#3B82F6"
                disabled={busy || Boolean(openRevision)}
                onChange={(_, data) =>
                  setFields((old) => ({ ...old, color: data.value.toUpperCase() }))
                }
              />
            </Field>
            <fieldset disabled={busy || selected?.status === 'published'}>
              <legend>Route components</legend>
              {instances
                .filter((instance) => !memberScopeIds || memberScopeIds.includes(instance.id))
                .map((instance, index) => {
                  const other = routes.find(
                    (route) => route.id !== selectedId && route.instanceIds.includes(instance.id),
                  );
                  return (
                    <label key={instance.id} style={{ display: 'block' }}>
                      <input
                        type="checkbox"
                        aria-label={`Include component ${instance.id}`}
                        checked={members.includes(instance.id)}
                        disabled={Boolean(other)}
                        onChange={(event) =>
                          setMembers((old) =>
                            event.target.checked
                              ? [...old, instance.id]
                              : old.filter((id) => id !== instance.id),
                          )
                        }
                      />
                      Component {index + 1}: {instance.partNumber} · X {Math.round(instance.xMm)}, Y{' '}
                      {Math.round(instance.yMm)}, Z {Math.round(instance.zMm)} mm
                      {other ? ` (${routeLabel(other)})` : ''}
                    </label>
                  );
                })}
            </fieldset>
            <Button
              type="submit"
              appearance={selected?.status === 'draft' && !unsavedChanges && !isRevision ? 'secondary' : 'primary'}
              disabled={
                busy ||
                externalBusy ||
                loading ||
                Boolean(openRevision) ||
                (!isRevision && selected?.status !== 'published' &&
                  (projectPurposes.loading ||
                    Boolean(projectPurposes.error) ||
                    (Boolean(fields.purpose) && !purposeOptions.includes(fields.purpose)) ||
                    purposeOptions.length === 0)) ||
                (selected?.status === 'published' && selected.color === fields.color)
              }
            >
              {isRevision ? 'Save revision draft' : selected?.status === 'published' ? 'Save colour' : 'Save draft'}
            </Button>
            {unsavedChanges && selected && <Button type="button" disabled={busy} onClick={() => edit(selected)}>
              Revert unsaved changes
            </Button>}
            {!onNewRoute ? (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  memberSelectionEpoch.current++;
                  selectedMembershipRoute.current = '';
                  setSelectedId('');
                  setFields(empty);
                  setMembers([]);
                  setMessage('');
                  onSelectionChange?.(null);
                }}
              >
                New route
              </Button>
            ) : null}
          </form>
        ) : null}
        {selected && !isRevision && <>
          <Subtitle2 as="h4" className={styles.heading}>Tray association</Subtitle2>
          <Caption1 block>{selected.exportedTrayId || selected.projectTrayId
            ? `Linked to Trays · ${selected.tag}`
            : 'Associate an existing tray to use its identifier and purpose. Add to trays list can also create a row.'}</Caption1>
        </>}
        {selected && !isRevision ? (
          <Button
            disabled={busy || unsavedChanges}
            onClick={() => {
              void addToTraysList();
            }}
          >
            Add to trays list
          </Button>
        ) : null}
        {selected?.status === 'draft' && !isRevision && !selected.exportedTrayId ? (
          <Button disabled={busy || externalBusy || unsavedChanges} onClick={() => {
            setAssociationTrays([]);
            setAssociationChoice('');
            setAssociationSearch('');
            setAssociationError('');
            setAssociationRoute(selected.id);
          }}>
            Associate tray
          </Button>
        ) : null}
        <Dialog open={associationOpen} onOpenChange={(_, data) => {
          if (!data.open && !busy) setAssociationRoute('');
        }}>
          <DialogSurface>
            <DialogBody>
              <DialogTitle>Associate tray</DialogTitle>
              <DialogContent>
                <Caption1 block>The existing Trays row stays unchanged. The CAD route takes its identifier and purpose.</Caption1>
                <Field label="Search Trays">
                  <Input value={associationSearch} disabled={busy} onChange={(_, data) => {
                    setAssociationChoice('');
                    setAssociationLoading(true);
                    setAssociationSearch(data.value);
                  }} />
                </Field>
                <Field label="Existing tray">
                  <select aria-label="Existing tray" value={associationChoice} disabled={busy || associationLoading} onChange={event => {
                    setAssociationError('');
                    setAssociationChoice(event.target.value);
                  }}>
                    <option value="">{associationLoading ? 'Loading Trays…' : 'Select a tray'}</option>
                    {associationTrays.map(tray => <option key={tray.id} value={tray.id} disabled={tray.available === false}>
                      {tray.name}{tray.type ? ' | ' + tray.type : ''}{tray.lengthMm != null ? ' | ' + tray.lengthMm + ' mm' : ''}{tray.available === false ? ' | Already linked' : ''}
                    </option>)}
                  </select>
                </Field>
                {!associationLoading && !associationError && <Caption1 block>{associationTrays.length
                  ? `${associationTrays.length} ${associationSearch.trim() ? 'matching' : 'project'} Trays rows`
                  : 'No Trays rows match.'}</Caption1>}
                {associationError && <div role="alert">{associationError}
                  {recovery[associationError] && <div>{recovery[associationError]}</div>}
                </div>}
              </DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setAssociationRoute('')}>Cancel</Button>
                <Button appearance="primary" disabled={busy || associationLoading || !associationChoice || Boolean(associationError)}
                  onClick={() => void associateTray()}>Associate</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
        {selected && !isRevision ? (
          <Caption1>
            Routes can be separate or connect to nearby trays using the project connection gap.
            Sections within one route can also be separate. Empty gaps are not included in the saved
            tray length. Cable routing checks the current purposes and registered barriers.
          </Caption1>
        ) : null}
        {selected?.status === 'draft' && !isRevision ? (
          <fieldset disabled={busy}>
            <legend>Optional alignment with the existing routing network</legend>
            {automaticPoints && <Caption1 block>{alignmentAdvice[automaticPoints.status]}</Caption1>}
            <Caption1>
              Route ends and compatible network points are detected automatically. Nearby
              installation transitions can connect differently oriented ends without moving
              components; their distance counts towards routing length.
            </Caption1>
            <Button
              disabled={busy || unsavedChanges || automaticLoading}
              onClick={() => {
                void autoConnect();
              }}
            >
              Auto-select connection points
            </Button>
            {automaticLoading ? <Spinner size="tiny" label="Finding connection points…" /> : null}
            {attachmentMessage ? <p>{attachmentMessage}</p> : null}
            {automaticPoints?.diagnostics?.message ? (
              <p>{automaticPoints.diagnostics.message}</p>
            ) : null}
            {automaticPoints?.attachments.length ? (
              <ul aria-label="Automatically selected network connections">
                {automaticPoints.attachments.map((attachment, index) => (
                  <li key={index}>
                    Component{' '}
                    {instances.findIndex((instance) => instance.id === attachment.instanceId) + 1}{' '}
                    {attachment.portName} → {attachment.targetRouteCode ?? 'Existing network point'}
                    {attachment.gapMm != null ? ` · ${Math.round(attachment.gapMm)} mm` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
            {automaticPoints?.diagnostics?.logicalTransitions?.length ? (
              <ul aria-label="Installation routing transitions">
                {automaticPoints.diagnostics.logicalTransitions.map((link, index) => (
                  <li key={index}>
                    Component{' '}
                    {instances.findIndex((instance) => instance.id === link.sourceInstanceId) + 1}{' '}
                    {link.sourcePortName} → component{' '}
                    {instances.findIndex((instance) => instance.id === link.targetInstanceId) + 1}{' '}
                    {link.targetPortName}: {Math.round(link.gapMm)} mm routing transition
                  </li>
                ))}
              </ul>
            ) : null}
            {automaticPoints?.diagnostics?.nearestGaps?.length ? (
              <ul aria-label="Component connection gaps">
                {automaticPoints.diagnostics.nearestGaps.slice(0, 4).map((gap, index) => (
                  <li key={index}>
                    Component{' '}
                    {instances.findIndex((instance) => instance.id === gap.sourceInstanceId) + 1}{' '}
                    {gap.sourcePortName} → component{' '}
                    {instances.findIndex((instance) => instance.id === gap.targetInstanceId) + 1}{' '}
                    {gap.targetPortName}: {Math.round(gap.gapMm)} mm
                    {gap.orientationAligned === false ? ' · orientation differs' : ''}
                  </li>
                ))}
              </ul>
            ) : null}
            <Button
              disabled={busy || automaticLoading || !pointsReady || unsavedChanges}
              onClick={() => {
                void networkAction('align');
              }}
            >
              Align whole route to network point
            </Button>
          </fieldset>
        ) : null}
        {unsavedChanges ? <Caption1>{isRevision ? 'Save the revision draft before reviewing it.' : 'Save or revert your changes before continuing.'}</Caption1> : null}
        {selected && !isRevision && !openRevision && (selected.exportedTrayId || selected.projectTrayId) ? (
          <fieldset>
            <legend>Substitute STEP geometry</legend>
            {selected.profileNeedsReview && <Caption1 block>The linked tray changed. Compare its type, size and purpose with STEP.</Caption1>}
            {selected.substituteStep && <Caption1 block>{selected.realTrayType
              ? `Trays type: ${selected.realTrayType}` : 'Using the real profile from Trays.'}</Caption1>}
            {profileReview?.scope === profileScope ? <>
              <p>Trays: {profileReview.real.trayType} &middot; {profileReview.real.widthMm} &times; {profileReview.real.heightMm} mm</p>
              <p>STEP: {profileReview.step.trayType} &middot; {profileReview.step.widthMm} &times; {profileReview.step.heightMm} mm</p>
              {profileReview.previousPurpose && profileReview.purpose !== profileReview.previousPurpose &&
                <p>Route purpose: {profileReview.previousPurpose} &rarr; {profileReview.purpose}</p>}
              {selected.substituteStep && <>
                <Field label="Trays type"><Input value={profileEdit.trayType} maxLength={500}
                  onChange={(_, data) => setProfileEdit(old => ({ ...old, trayType: data.value }))} /></Field>
                <Field label="Trays width (mm)"><Input type="number" value={profileEdit.widthMm}
                  onChange={(_, data) => setProfileEdit(old => ({ ...old, widthMm: data.value }))} /></Field>
                <Field label="Trays height (mm)"><Input type="number" value={profileEdit.heightMm}
                  onChange={(_, data) => setProfileEdit(old => ({ ...old, heightMm: data.value }))} /></Field>
                <Field label="Trays purpose"><select value={profileEdit.purpose}
                  onChange={event => setProfileEdit(old => ({ ...old, purpose: event.target.value }))}>
                  {[...new Set([profileReview.purpose, ...purposeOptions])].map(purpose => <option key={purpose}>{purpose}</option>)}
                </select></Field>
              </>}
              <Button disabled={busy || externalBusy || unsavedChanges || (selected.substituteStep &&
                (!profileEdit.trayType.trim() || !profileEdit.purpose || !(Number(profileEdit.widthMm) > 0) || !(Number(profileEdit.heightMm) > 0)))}
                onClick={() => void reviewProfile(true)}>{selected.substituteStep ? 'Save Trays profile' : 'Use Trays profile for capacity'}</Button>
              <Button disabled={busy} onClick={() => setProfileReview(null)}>Cancel</Button>
            </> : <Button disabled={busy || externalBusy || unsavedChanges} onClick={() => void reviewProfile(false)}>Review Trays and STEP profiles</Button>}
          </fieldset>
        ) : null}
        {selected && <>
          <Subtitle2 as="h4" className={styles.heading}>Network publication</Subtitle2>
          <Caption1 block>{isRevision ? 'Review affected cables before publishing this revision.'
            : selected.status === 'published' ? 'This route is in the routing network.'
            : 'Publish the saved route for cable calculations. Path Finder checks the current network and geometry.'}</Caption1>
        </>}
        {selected?.status === 'published' ? (
          <Button
            disabled={busy || externalBusy || unsavedChanges}
            onClick={() => void revisionAction('start')}
          >
            {openRevision ? 'Open revision draft' : 'Start revision'}
          </Button>
        ) : null}
        {selected && !isRevision && !openRevision ? (
          <Button
            appearance={selected.status === 'draft' && !unsavedChanges ? 'primary' : 'secondary'}
            disabled={busy || unsavedChanges}
            onClick={() => {
              void networkAction(selected.status === 'published' ? 'withdraw' : 'publish');
            }}
          >
            {selected.status === 'published'
              ? 'Withdraw from routing network'
              : 'Publish'}
          </Button>
        ) : null}
        {selected?.status === 'draft' && !isRevision ? (
          <Button disabled={busy} onClick={() => setRemoveCandidate(selected)}>
            Remove route group
          </Button>
        ) : null}
        {routingError && selected?.id === routingError.routeId ? (
          <div
            role="alert"
            style={{
              backgroundColor: tokens.colorStatusDangerBackground1,
              border: `1px solid ${tokens.colorStatusDangerBorder1}`,
              borderRadius: tokens.borderRadiusMedium,
              color: tokens.colorStatusDangerForeground1,
              marginBlock: tokens.spacingVerticalS,
              padding: tokens.spacingVerticalS,
            }}
          >
            <strong>Routing network update failed for {selected.name}</strong>
            <div>{routingError.message}</div>
            {recovery[routingError.message] && <div>{recovery[routingError.message]}</div>}
          </div>
        ) : null}
        {isRevision ? (
          <>
            <Caption1 block>You can edit and save this draft even after network regeneration. Review checks the current network before publishing.</Caption1>
            <Button
              disabled={busy || externalBusy || unsavedChanges}
              onClick={() => void autoConnect()}
            >
              Recalculate connection points
            </Button>
            <Button
              appearance="primary"
              disabled={busy || externalBusy || unsavedChanges}
              onClick={() => void revisionAction('review')}
            >
              Review revision
            </Button>
            <Button disabled={busy || externalBusy} onClick={() => setDiscardRevisionOpen(true)}>
              Discard revision
            </Button>
          </>
        ) : null}
        {isRevision && revisionReview ? (
          <section aria-label="Review route revision" ref={revisionReviewSection} tabIndex={-1}>
            <Title3>Review route revision</Title3>
            {revisionReview.trayProfile && <p>Updated Trays profile: {revisionReview.trayProfile.trayType} · {revisionReview.trayProfile.widthMm} × {revisionReview.trayProfile.heightMm} mm</p>}
            {revisionReview.cables.length ? (
              <>
                <p>
                  {revisionReview.cables.filter((cable) => cable.needsRecalculation).length} of{' '}
                  {revisionReview.cables.length} affected cables need recalculation.
                </p>
                <ul aria-label="Affected cables" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
                  {revisionReview.cables.map((cable) => (
                    <li key={cable.id}>
                      <strong>{cable.tag}</strong> ·{' '}
                      {cable.needsRecalculation ? 'Needs recalculation' : 'Can keep its saved route'}
                      {cable.reason ? ` · ${cable.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </>
            ) : <p>No saved cables use this route.</p>}
            <Button disabled={busy} onClick={() => setRevisionReview(null)}>
              Back to editing
            </Button>
            <Button
              appearance="primary"
              disabled={busy || externalBusy || unsavedChanges}
              onClick={() => void revisionAction('publish')}
            >
              Publish revision
            </Button>
          </section>
        ) : null}
        <Dialog open={discardRevisionOpen} onOpenChange={(_, data) => {
          if (!data.open && !busy) setDiscardRevisionOpen(false);
        }}>
          <DialogSurface>
            <DialogBody>
              <DialogTitle>Discard revision draft?</DialogTitle>
              <DialogContent>Draft changes will be removed. The published route stays active.</DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setDiscardRevisionOpen(false)}>Cancel</Button>
                <Button appearance="primary" disabled={busy || externalBusy} onClick={() => void revisionAction('discard')}>
                  Discard draft
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
        <Dialog
          open={Boolean(removeCandidate)}
          onOpenChange={(_, data) => {
            if (!data.open && !busy) setRemoveCandidate(null);
          }}
        >
          <DialogSurface>
            <DialogBody>
              <DialogTitle>Remove route group?</DialogTitle>
              <DialogContent>
                {removeCandidate?.name}
                <p>
                  The individual components remain available. Only the grouping, name, tag and group
                  colour are removed.
                </p>
              </DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setRemoveCandidate(null)}>
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  disabled={busy}
                  onClick={() => {
                    void removeGroup();
                  }}
                >
                  Remove group
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
        <div role="status" aria-live="polite">
          {message}
          {recovery[message] && <div>{recovery[message]}</div>}
        </div>
      </fieldset>
    </section>
  );
}
