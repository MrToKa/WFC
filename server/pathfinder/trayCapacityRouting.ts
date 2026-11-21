import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { canonicalPurposeJson, normalizeCatalogKey } from '../../shared/pathfinderPurposePolicy.js';
import { DEFAULT_DRAWING_MODES } from '../../shared/pathfinderDrawingPolicy.js';
import { AUTOMATIC_PAIR_LIMITS, automaticPairMandateHashInput, automaticPairMandateSchema } from '../../shared/pathfinderAutomaticPair.js';
import { assessTrayCapacity, effectiveTrayCapacityMinimum, TRAY_CAPACITY_DIAGNOSTICS_VERSION,
  TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS, trayCapacityDiagnosticsSchema,
  type TrayCapacityDiagnostics } from '../../shared/pathfinderTrayCapacity.js';
import { drawingRoutingContainsTray, type TrayDrawingPlacementData } from '../../shared/trayDrawingInputs.js';
import { trayBundleOverrideSchema } from '../../shared/trayDrawingSnapshot.js';
import { mapProjectRow, type ProjectRow } from '../models/project.js';
import { mapTrayRow, type TrayRow } from '../models/tray.js';
import { mapCableRow, type CableWithTypeRow, type PublicCable } from '../models/cable.js';
import { readDrawingPolicy } from './drawingPolicy.js';
import { normalizeLocation } from './matching.js';
import { cableExecutionFacts } from './cableRoutingControlRepository.js';
import { executionRoutingReasons } from '../../shared/cableRoutingControl.js';
import { normalizeCablePurpose } from '../../shared/routingCablePurposes.js';
import { SECONDARY_ROUTE_CODE } from '../../shared/pathfinderDirectSecondary.js';
import { isNativeRouteCode, MAX_NATIVE_ROUTE_CODE_LENGTH } from './jobContracts.js';
import { countSourceLocations, fitsSourceCorridor, leadsFromTo, sourceRoutePrefix, SOURCE_CORRIDOR_LIMITS,
  type SourceCorridorPlan, type SourcePath } from './sourceCorridors.js';
import { bundleCodes, readBundlePairs, readBundleRoute, type BundleRoute } from './cableRouteBundles.js';

const LIMIT = 100000;
const ASSESSMENT_CODES = 128;
const COST_TRAYS = 4096;
const digest = (value: unknown) => createHash('sha256').update(canonicalPurposeJson(value)).digest('hex');
const routeKey = (value: string) => value.normalize('NFC').trim().replace(/^\/+/, '').trim().toUpperCase();
const routeCode = (value: string) => '/' + routeKey(value);
const logical = (value: string | null) => value == null ? '' : normalizeLocation(value);
const groupKey = (cable: Pick<PublicCable, 'fromLocation' | 'toLocation' | 'mto'>) =>
  logical(cable.fromLocation) && logical(cable.toLocation)
    ? canonicalPurposeJson([logical(cable.fromLocation), logical(cable.toLocation), cable.mto]) : null;
const destinationKey = (cable: Pick<PublicCable, 'toLocation' | 'mto'>) => logical(cable.toLocation)
  ? canonicalPurposeJson([logical(cable.toLocation), cable.mto]) : null;
const bulkGroupKey = (cable: PublicCable) => {
  const pair = groupKey(cable);
  return pair ? canonicalPurposeJson([pair, normalizeCablePurpose(cable.purpose ?? '')]) : null;
};
function orderedCodes(routing: string | string[] | null): string[] {
  const values = (Array.isArray(routing) ? routing : routing?.split('/') ?? []).map(routeCode)
    .filter(value => value !== '/' && value !== SECONDARY_ROUTE_CODE);
  return values.filter((value, index) => index === 0 || value !== values[index - 1]);
}
function commonSuffix(left: string[], right: string[]): string[] {
  let length = 0; while (length < left.length && length < right.length && left[left.length - length - 1] === right[right.length - length - 1]) length++;
  return length ? left.slice(-length) : [];
}
const unionRouting = (current: string | null, proposed: string | null): string | null => {
  const codes = [...new Set([current, proposed].flatMap(value => value?.split('/').map(routeKey).filter(Boolean) ?? []))];
  return codes.length ? codes.map(routeCode).join('') : null;
};

type PolicyIssue = TrayCapacityDiagnostics['policyIssue'];
export type TrayCapacityRoutingContext = {
  sequentialRebalance?: boolean;
  bundleRoute?: BundleRoute;
  policy: { enabled: boolean; minimumFreeSpacePercent: number | null; effectiveMinimumFreeSpacePercent: number | null;
    tolerancePercentagePoints: 3; policyIssue?: PolicyIssue };
  minimumFreeSpacePercent: number | null; effectiveMinimumFreeSpacePercent: number | null;
  tolerancePercentagePoints: 3; occupancySha256: string; groupKey: string; groupCableCount: number; groupCableIds: string[];
  restrictionEnabled: boolean; routeCostMultipliers: Array<{ routeCode: string; multiplier: number }>;
  parallelPowerTrayOccupancies: Array<{ routeCode: string; occupiedPercent: number }>;
  sameToGroupKey: string; sameToGroupCableIds: string[]; preferredCorridors: string[][];
  sourceCorridorPlan?: SourceCorridorPlan;
  settledSource: { id: string; proposalHash: string; cableId: string; dependencies: unknown; result: unknown } | null;
  evaluate: (routeCodes: string[]) => TrayCapacityDiagnostics;
  score: (routeCodes: string[]) => { assessment: TrayCapacityDiagnostics; bottleneckOccupiedPercent: number | null;
    meanOccupiedPercent: number | null; knownTrayCount: number; unknownTrayCount: number; sharedSuffixRouteCodes: string[] };
};

/** Builds the effective placement for this job without changing the Cable List.
 * Explicit bulk runs release eligible old placements and reserve a common route for each compatible group. */
export async function readTrayCapacityRouting(client: PoolClient, input: {
  projectId: string; jobId: string; cableId: string; bundleRouting?: boolean;
}): Promise<TrayCapacityRoutingContext | null> {
  const { projectId, jobId, cableId } = input;
  const row = (await client.query<ProjectRow>('/* tray-capacity:project */ SELECT p.* FROM projects p WHERE p.id=$1', [projectId])).rows[0];
  if (!row) return null;
  const restrictionEnabled = row.cable_layout_settings?.autoRerouteForFreeSpace === true;
  const project = mapProjectRow(row), minimum = project.cableLayout.minFreeSpacePercent;
  const effectiveMinimum = effectiveTrayCapacityMinimum(minimum);
  const trayRows = (await client.query<TrayRow>('/* tray-capacity:trays */ SELECT * FROM trays WHERE project_id=$1 ORDER BY name,id LIMIT 100001', [projectId])).rows;
  const cableRows = (await client.query<CableWithTypeRow & { cable_write_revision: string; control_revision: string | null;
    manual_protected: boolean | null; execution_locked: boolean | null; effective_routing: string | null }>(`/* tray-capacity:cables */
    SELECT c.*,c.cable_write_revision::text,
    ct.name AS type_name,ct.purpose AS type_purpose,ct.diameter_mm AS type_diameter_mm,ct.weight_kg_per_m AS type_weight_kg_per_m,
    k.revision::text AS control_revision,k.manual_protected,k.execution_locked,
    CASE WHEN k.execution_locked THEN k.execution_routing WHEN k.manual_protected THEN k.manual_routing ELSE c.routing END AS effective_routing
    FROM cables c JOIN cable_types ct ON ct.id=c.cable_type_id AND ct.project_id=c.project_id
    LEFT JOIN pf_cable_routing_controls k ON k.project_id=c.project_id AND k.cable_id=c.id
    WHERE c.project_id=$1 ORDER BY c.cable_id,c.id LIMIT 100001`, [projectId])).rows;
  const trays = trayRows.slice(0, LIMIT).map(mapTrayRow), cables = cableRows.slice(0, LIMIT).map(mapCableRow);
  const pairs = input.bundleRouting ? await readBundlePairs(client, projectId, cables) : null;
  const routeGroup = (cable: PublicCable) => pairs?.get(cable.id)?.key ?? groupKey(cable);
  const bulkRouteGroup = (cable: PublicCable) => pairs?.get(cable.id)?.key ?? bulkGroupKey(cable);
  const routingForPeer = (routing: string | null, donorId: string, peerId: string) => {
    const donor = pairs?.get(donorId), peer = pairs?.get(peerId);
    if (!routing || !donor || !peer || donor.key !== peer.key || donor.reverse === peer.reverse) return routing;
    return bundleCodes(routing)?.reverse().join('') ?? routing;
  };
  const source = cables.find(value => value.id === cableId), sourceKey = source ? routeGroup(source) : null;
  const toKey = source ? destinationKey(source) : null;
  const toGroup = toKey ? cables.filter(value => destinationKey(value) === toKey) : [];
  const groups = new Map<string, PublicCable[]>();
  for (const cable of cables) {
    const key = routeGroup(cable); if (!key) continue;
    const previous = groups.get(key); if (previous) previous.push(cable); else groups.set(key, [cable]);
  }
  const completed = (await client.query<{ cable_id: string; status: string; route_codes: unknown; route_text: string | null;
    cable_inputs: unknown; sealed: boolean }>(`/* tray-capacity:completed */
    SELECT p.cable_id,p.status,p.dependencies->'cableInputs' AS cable_inputs,
      p.result->'route'->>'routeText' AS route_text,
      EXISTS(SELECT 1 FROM pf_revision_results s WHERE s.project_id=p.project_id AND s.proposal_id=p.id AND s.cable_id=p.cable_id) AS sealed,
      CASE WHEN octet_length((p.result->'route'->'routeCodes')::text)<=262144 THEN p.result->'route'->'routeCodes' ELSE NULL END AS route_codes
    FROM pf_proposals p
    JOIN pf_job_items i ON i.project_id=p.project_id AND i.job_id=p.job_id AND i.cable_id=p.cable_id
    WHERE p.project_id=$1 AND p.job_id=$2 AND i.state='complete' AND p.status IN ('calculated','no_path')
      AND i.status=p.status AND (p.status='no_path' OR p.result->'route'->>'success'='true')
    ORDER BY p.created_at,p.id LIMIT 100001`, [projectId, jobId])).rows;
  // A retained, admitted automatic-pair mandate is a planning indication only.
  // It cannot authorize a write, renew a login, or override the normal writer's checks.
  const mandateRows = (await client.query<{ project_id: string; job_id: string; cable_id: string; id: string; actor_id: string;
    login_id: string; record_sha256: string; record: unknown; bulk_job: boolean; plan_active: boolean;
    item_state: string; item_status: string }>(`/* tray-capacity:mandates */
    SELECT m.project_id,m.job_id,m.cable_id,m.id,m.actor_id,m.login_id,m.record_sha256,
      CASE WHEN octet_length(m.record::text)<=65536 THEN m.record ELSE NULL END AS record,
      j.bulk_submission_sha256 IS NOT NULL AS bulk_job,
      NOT j.cancel_requested AND j.state IN ('queued','running','complete')
        AND d.status IN ('pending','running','unknown') AS plan_active,
      i.state AS item_state,i.status AS item_status
    FROM pf_automatic_pair_mandates m
    JOIN pf_jobs j ON j.project_id=m.project_id AND j.id=m.job_id
    JOIN pf_job_items i ON i.project_id=m.project_id AND i.job_id=m.job_id AND i.cable_id=m.cable_id
    LEFT JOIN pf_automatic_pair_dispatch d ON d.project_id=m.project_id AND d.job_id=m.job_id AND d.cable_id=m.cable_id
    WHERE m.project_id=$1 AND m.job_id=$2 ORDER BY m.cable_id LIMIT 10001`, [projectId, jobId])).rows;
  const currentRows = new Map(cableRows.map(value => [value.id, value]));
  const replaceableRouting = new Set<string>();
  const pendingPlacements = new Set<string>(), proposedPlacements = new Set<string>(), bulkCandidates = new Set<string>();
  const completedByCable = new Map(completed.slice(0, LIMIT).map(proposal => [proposal.cable_id, proposal]));
  const now = Date.now();
  let sequentialRebalance = false;
  for (const mandateRow of mandateRows.slice(0, AUTOMATIC_PAIR_LIMITS.cables)) {
    const parsed = automaticPairMandateSchema.safeParse(mandateRow.record); if (!parsed.success) continue;
    const mandate = parsed.data;
    if (mandate.projectId !== projectId || mandate.jobId !== jobId || mandate.projectId !== mandateRow.project_id || mandate.jobId !== mandateRow.job_id
      || mandate.cableId !== mandateRow.cable_id || mandate.id !== mandateRow.id || mandate.actorId !== mandateRow.actor_id || mandate.loginId !== mandateRow.login_id
      || mandate.contentSha256 !== mandateRow.record_sha256 || digest(automaticPairMandateHashInput(mandate)) !== mandate.contentSha256) continue;
    const bulk = mandateRow.bulk_job && mandate.source.kind === 'explicit-job' && mandate.source.bulkSubmission === true;
    sequentialRebalance ||= bulk;
    const current = currentRows.get(mandate.cableId);
    if (!current) continue;
    const revisionMatches = current.cable_write_revision === mandate.cableWriteRevision;
    if (revisionMatches) replaceableRouting.add(mandate.cableId);
    if (!bulk || Date.parse(mandate.authorityExpiresAt) <= now
      || current.manual_protected || executionRoutingReasons(cableExecutionFacts(current), current.execution_locked === true).length
      || (mandate.ownership.kind === 'policy' && mandate.ownership.controlRevision !== current.control_revision)) continue;
    const proposal = completedByCable.get(mandate.cableId);
    const storedGroupRoute = proposal?.sealed && proposal.status === 'calculated' && proposal.route_text
      && current.effective_routing === proposal.route_text;
    if (storedGroupRoute) bulkCandidates.add(mandate.cableId);
    if (!revisionMatches || !mandateRow.plan_active) continue;
    bulkCandidates.add(mandate.cableId);
    if (mandateRow.item_state === 'waiting' || mandateRow.item_state === 'running') pendingPlacements.add(mandate.cableId);
    if (mandateRow.item_state === 'complete' && mandateRow.item_status === 'calculated') proposedPlacements.add(mandate.cableId);
  }
  const bulkKey = source && bulkCandidates.has(cableId) ? bulkRouteGroup(source) : null;
  const bulkGroups = new Map<string, PublicCable[]>();
  for (const cable of cables) {
    const key = bulkCandidates.has(cable.id) ? bulkRouteGroup(cable) : null;
    if (key) {
      const members = bulkGroups.get(key) ?? [];
      members.push(cable);
      bulkGroups.set(key, members);
    }
  }
  const group = !source ? [] : sequentialRebalance ? (bulkKey && bulkGroups.get(bulkKey)) || [source]
    : cables.filter(value => value.id === cableId || (sourceKey !== null && routeGroup(value) === sourceKey));
  const groupIds = new Set(group.map(value => value.id));
  const fallbackGroupIds = group.length ? group.map(value => value.id) : [cableId];
  const occupancy = new Map(cables.map(value => [value.id, { ...value,
    routing: pendingPlacements.has(value.id) ? null : sequentialRebalance ? currentRows.get(value.id)!.effective_routing : value.routing }]));
  const originalRouting = new Map(cables.map(value => [value.id, value.routing]));
  const observedPaths = new Map<string, string[]>();
  const plannedGroupRoutes = new Map<string, { cableId: string; routing: string }>();
  for (const member of sequentialRebalance ? [] : toGroup) {
    const key = routeGroup(member), codes = orderedCodes(member.routing);
    if (key && !observedPaths.has(key) && codes.length && codes.length <= ASSESSMENT_CODES && codes.every(code => code.length <= MAX_NATIVE_ROUTE_CODE_LENGTH)) observedPaths.set(key, codes);
  }
  for (const proposal of completed.slice(0, LIMIT)) {
    if (proposal.status !== 'no_path' && proposal.status !== 'calculated') continue;
    const donor = occupancy.get(proposal.cable_id); if (!donor) continue;
    const dependency = proposal.cable_inputs as { fromLocation?: unknown; toLocation?: unknown; mto?: unknown } | null;
    if (dependency && (dependency.mto !== donor.mto
      || typeof dependency.fromLocation !== 'string' || logical(dependency.fromLocation) !== logical(donor.fromLocation)
      || typeof dependency.toLocation !== 'string' || logical(dependency.toLocation) !== logical(donor.toLocation))) continue;
    const rawCodes = proposal.route_codes;
    if (proposal.status === 'calculated' && (!Array.isArray(rawCodes) || !rawCodes.every(value => typeof value === 'string'))) continue;
    const routing = proposal.status === 'no_path' ? null : (rawCodes as string[]).map(routeCode).join('');
    if (sequentialRebalance) {
      if (routing !== null && proposal.sealed && bulkCandidates.has(donor.id)
        && (proposedPlacements.has(donor.id) || donor.routing === proposal.route_text)) {
        if (proposedPlacements.has(donor.id)) donor.routing = routing;
        const key = bulkRouteGroup(donor);
        if (key) plannedGroupRoutes.set(key, { cableId: donor.id, routing });
      }
      continue;
    }
    const key = routeGroup(donor), recipients = key ? groups.get(key) ?? [donor] : [donor];
    if (key && destinationKey(donor) === toKey) {
      const codes = proposal.status === 'calculated' ? orderedCodes(rawCodes as string[]) : [];
      if (codes.length && codes.length <= ASSESSMENT_CODES && codes.every(code => code.length <= MAX_NATIVE_ROUTE_CODE_LENGTH)) observedPaths.set(key, codes);
      else if (recipients.every(value => replaceableRouting.has(value.id))) observedPaths.delete(key);
    }
    for (const recipient of recipients) {
      // A mandate permits planning replacement of the active group, but is not
      // evidence that another group's writer committed. Retain its stored route
      // as well as its proposal, deduplicated per cable and tray.
      occupancy.get(recipient.id)!.routing = unionRouting(originalRouting.get(recipient.id) ?? null, routingForPeer(routing, donor.id, recipient.id));
    }
  }
  if (sequentialRebalance) {
    for (const [key, { cableId: donorId, routing }] of plannedGroupRoutes) {
      for (const recipient of bulkGroups.get(key) ?? []) {
        if (pendingPlacements.has(recipient.id)) occupancy.get(recipient.id)!.routing = routingForPeer(routing, donorId, recipient.id);
      }
    }
    for (const member of toGroup) {
      const key = routeGroup(member), codes = orderedCodes(occupancy.get(member.id)?.routing ?? null);
      if (key && !observedPaths.has(key) && codes.length && codes.length <= ASSESSMENT_CODES
        && codes.every(code => code.length <= MAX_NATIVE_ROUTE_CODE_LENGTH)) observedPaths.set(key, codes);
    }
  }
  const bundleKey = source ? pairs?.get(source.id)?.key : undefined;
  const bundleGroup = bundleKey ? cables.filter(cable => pairs?.get(cable.id)?.key === bundleKey) : [];
  const bundleRoute = !pairs ? undefined : cableRows.length > LIMIT ? { kind: 'conflict' as const }
    : await readBundleRoute(client, projectId, jobId, cableId, bundleGroup, pairs);
  // Only observed paths with different From legs can establish a shared To corridor.
  // A same-destination member never inherits another member's unverified From prefix.
  const observations = [...observedPaths.entries()].slice(-64), suffixes = new Map<string, string[]>();
  for (let left = 0; left < observations.length; left++) for (let right = left + 1; right < observations.length; right++) {
    const suffix = commonSuffix(observations[left][1], observations[right][1]);
    if (suffix.length) suffixes.set(canonicalPurposeJson(suffix), suffix);
  }
  const preferredCorridors: string[][] = [];
  for (const suffix of [...suffixes.values()].sort((a, b) => b.length - a.length
    || (canonicalPurposeJson(a) < canonicalPurposeJson(b) ? -1 : canonicalPurposeJson(a) > canonicalPurposeJson(b) ? 1 : 0))) {
    if (!preferredCorridors.some(existing => commonSuffix(existing, suffix).length === suffix.length)) preferredCorridors.push(suffix);
    if (preferredCorridors.length === 16) break;
  }
  const settledRows = (await client.query<{ id: string; cable_id: string; proposal_hash: string; dependencies: unknown; result: unknown }>(`/* tray-capacity:settled-source */
    SELECT p.id,p.cable_id,p.proposal_hash,p.dependencies,
      CASE WHEN octet_length(p.result::text)<=8388608 THEN p.result ELSE NULL END AS result
    FROM pf_proposals p JOIN pf_job_items i ON i.project_id=p.project_id AND i.job_id=p.job_id AND i.cable_id=p.cable_id
    WHERE p.project_id=$1 AND p.job_id=$2 AND p.cable_id=ANY($3::uuid[]) AND (NOT $4::boolean OR p.cable_id<>$5)
      AND i.state='complete' AND i.status=p.status
      AND ((p.status='calculated' AND p.result->'route'->>'success'='true')
        OR (p.status='no_path' AND p.result->'trayCapacity'->>'outcome'='no-capacity'
          AND jsonb_typeof(p.result->'trayCapacity'->'query')='object'))
    ORDER BY p.created_at DESC,p.id DESC LIMIT 1`, [projectId, jobId, fallbackGroupIds, sequentialRebalance, cableId])).rows;
  const settled = settledRows[0];
  const settledSource = settled?.result && groupIds.has(settled.cable_id)
    ? { id: settled.id, proposalHash: settled.proposal_hash, cableId: settled.cable_id, dependencies: settled.dependencies, result: settled.result } : null;
  const overrideRows = (await client.query<{ tray_id: string; revision: string; value: unknown }>(
    '/* tray-capacity:overrides */ SELECT tray_id,revision::text,value FROM pf_tray_drawing_settings WHERE project_id=$1 ORDER BY tray_id LIMIT 100001', [projectId])).rows;
  const materialRows = (await client.query<{ id: string; tray_type: string; rung_height_mm: string | number | null }>(`/* tray-capacity:materials */
    SELECT id,tray_type,rung_height_mm FROM material_trays
    WHERE lower(trim(tray_type)) IN (SELECT DISTINCT lower(trim(tray_type)) FROM trays WHERE project_id=$1)
    ORDER BY id LIMIT 100001`, [projectId])).rows;
  const drawingPolicy = await readDrawingPolicy(client, projectId);
  const policyIssue: PolicyIssue = trayRows.length > COST_TRAYS || cableRows.length > LIMIT || completed.length > LIMIT || mandateRows.length > AUTOMATIC_PAIR_LIMITS.cables
    || overrideRows.length > LIMIT || materialRows.length > LIMIT ? 'CAPACITY_INPUT_LIMIT'
    : !source ? 'CAPACITY_GROUP_UNAVAILABLE' : restrictionEnabled && effectiveMinimum === null ? 'CAPACITY_MINIMUM_REQUIRED' : undefined;
  const occupancySha256 = digest({ projectId, layout: project.cableLayout,
    cables: cableRows.slice(0, LIMIT).map(value => ({ id: value.id, cableTypeId: value.cable_type_id,
      diameter: value.type_diameter_mm, purpose: value.type_purpose, mto: value.mto, from: value.from_location, to: value.to_location,
      routing: groupIds.has(value.id) ? null : occupancy.get(value.id)?.routing ?? null })),
    // Corridor affinity selects a native query; it is not physical occupancy.
    // In particular an owned no_path completion may remove an observation without
    // changing the other cables that must be reserved while clearing this group.
    // Business-write revisions and proposal/mandate provenance do not change
    // placement when the effective physical routing and cable data are equal.
    // Hash the mapped placement facts explicitly. Raw PostgreSQL tray rows also
    // contain Date objects and audit metadata, neither of which belongs to this
    // strict JSON-domain physical identity. Length and grounding-weight settings
    // are not consumed by the drawing placement/capacity calculation.
    group: fallbackGroupIds, trays: trays.map(tray => ({ id: tray.id, name: tray.name, type: tray.type, purpose: tray.purpose,
      widthMm: tray.widthMm, heightMm: tray.heightMm, useTrefoilClamps: tray.useTrefoilClamps })),
    overrides: overrideRows, materialRows, drawingPolicy });
  const byCode = new Map<string, typeof trays>();
  for (const tray of trays) { const key = routeKey(tray.name), old = byCode.get(key); if (old) old.push(tray); else byCode.set(key, [tray]); }
  const overrides = new Map(overrideRows.map(value => [value.tray_id, value.value]));
  const cableList = [...occupancy.values()].filter(value => !groupIds.has(value.id) || !replaceableRouting.has(value.id));
  const measure = (code: string, members: PublicCable[]): TrayCapacityDiagnostics['trays'][number] => {
    const matches = byCode.get(routeKey(code));
    if (policyIssue || !matches || matches.length !== 1) {
      const value = { routeCode: code, freeSpacePercent: null, status: 'unavailable' as const,
        occupancyPercent: null,
        diagnosticCodes: [policyIssue ?? (matches ? 'CAPACITY_TRAY_AMBIGUOUS' : 'CAPACITY_TRAY_NOT_FOUND')] };
      return value;
    }
    const tray = matches[0], onTray = [...new Map([...cableList.filter(value => drawingRoutingContainsTray(value.routing, tray.name)), ...members]
      .map(value => [value.id, value])).values()]
      .sort((a, b) => a.cableId - b.cableId || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const materials = materialRows.filter(value => value.tray_type.trim().toLowerCase() === (tray.type ?? '').trim().toLowerCase());
    const purpose = tray.purpose ? normalizeCatalogKey(tray.purpose) : null;
    const drawingRule = drawingPolicy.rules.find(value => value.purposeKey === purpose);
    const modes = drawingRule?.categoryModes ?? { ...DEFAULT_DRAWING_MODES };
    const override = trayBundleOverrideSchema.nullable().safeParse(overrides.get(tray.id) ?? null);
    const data: TrayDrawingPlacementData = { project, tray, trayCables: onTray,
      materialTrays: materials.slice(0, 1).map(value => ({ id: value.id, type: value.tray_type,
        rungHeightMm: value.rung_height_mm === null ? null : Number(value.rung_height_mm) })) };
    return { routeCode: code, ...assessTrayCapacity({ data, override: override.success ? override.data : null, categoryModes: modes, purposeModes: drawingRule?.purposeModes,
      minimumFreeSpacePercent: minimum, restrictionEnabled,
      ...(materials.length > 1 ? { unavailableDiagnostic: 'DRAWING_MATERIAL_AMBIGUOUS' }
        : !override.success ? { unavailableDiagnostic: 'CAPACITY_OVERRIDE_INVALID' } : {}) }) };
  };
  const evaluated = new Map<string, TrayCapacityDiagnostics['trays'][number]>();
  const assess = (code: string) => {
    const known = evaluated.get(code); if (known) return known;
    const value = measure(code, group);
    evaluated.set(code, value);
    return value;
  };
  let sourceCorridorPlan: SourceCorridorPlan | undefined;
  let openingCohort: PublicCable[] | undefined;
  const projections = new Map<string, TrayCapacityDiagnostics['trays'][number]>();
  const projectSource = (code: string) => {
    if (!openingCohort) return assess(code);
    const known = projections.get(code);
    if (known) return known;
    const projected = measure(code, openingCohort);
    projections.set(code, projected);
    return projected;
  };
  if (bulkKey && source && !policyIssue) {
    const counts = countSourceLocations(cables.map(cable => [logical(cable.fromLocation), logical(cable.toLocation)]));
    const from = logical(source.fromLocation), to = logical(source.toLocation);
    // A fan-out owns its source even when one of its destinations is a larger hub.
    const destinations = new Set(cables.filter(cable => logical(cable.fromLocation) === from)
      .map(cable => logical(cable.toLocation)).filter(key => key && key !== from));
    const reversed = destinations.size < 2 && leadsFromTo(from, to, counts);
    const sourceLocation = reversed ? to : from;
    const fixed = new Map<string, SourcePath>();
    const adopted = new Map<string, SourcePath>();
    const pending: PublicCable[] = [];
    for (const member of cables) {
      const start = logical(member.fromLocation), end = logical(member.toLocation);
      if (groupIds.has(member.id) || start === end || (start !== sourceLocation && end !== sourceLocation)) continue;
      if (member.mto !== source.mto || normalizeCablePurpose(member.purpose ?? '') !== normalizeCablePurpose(source.purpose ?? '')) continue;
      const memberReversed = end === sourceLocation;
      const directedCodes = (routing: string | null) => sourceRoutePrefix(routing, memberReversed);
      const stored = currentRows.get(member.id)!;
      const protectedRoute = stored.manual_protected || stored.execution_locked
        || executionRoutingReasons(cableExecutionFacts(stored)).length > 0;
      if (protectedRoute) {
        const codes = directedCodes(stored.effective_routing);
        if (codes.length && fixed.size < SOURCE_CORRIDOR_LIMITS.pathsPerKind) fixed.set(codes.join(''), { codes, kind: 'fixed' });
        continue;
      }
      const key = bulkRouteGroup(member);
      const planned = key ? plannedGroupRoutes.get(key) : undefined;
      if (key && planned) {
        const codes = directedCodes(routingForPeer(planned.routing, planned.cableId, member.id));
        if (codes.length && !adopted.has(key) && adopted.size < SOURCE_CORRIDOR_LIMITS.pathsPerKind) adopted.set(key, { codes, kind: 'adopted' });
        continue;
      }
      if (pendingPlacements.has(member.id)) pending.push(member);
    }
    const paths = [...fixed.values(), ...adopted.values()];
    if (!adopted.size && pending.length) openingCohort = [...group, ...pending];
    if (paths.length) sourceCorridorPlan = {
      paths, reversed,
      fitsRemainingCohort(prefix) {
        return prefix.every(code => fitsSourceCorridor(projectSource(code)));
      },
      projectedOccupancy: code => projectSource(code).occupancyPercent ?? null,
    };
  }
  // The first other-From path can seed a soft destination affinity before two
  // paths establish a proven common suffix. These weights never copy its feeder
  // geometry or claim that its whole prefix is already a shared corridor.
  const destinationAffinityCodes = preferredCorridors.length ? [] : observations.find(([key]) => key !== sourceKey)?.[1] ?? [];
  const preferredCodes = new Set([...preferredCorridors.flat(), ...destinationAffinityCodes]);
  const parallelPowerTrayOccupancies: TrayCapacityRoutingContext['parallelPowerTrayOccupancies'] = [];
  const routeCostMultipliers = trays.length > COST_TRAYS ? [] : [...byCode.keys()].map(key => routeCode(key))
    .filter(isNativeRouteCode).sort().map(code => {
      // Price each possible common tray for the source bundle. Only the exact
      // From/To group is placed and checked when a native route is selected.
      const occupancy = projectSource(code).occupancyPercent;
      if (occupancy != null) parallelPowerTrayOccupancies.push({ routeCode: code, occupiedPercent: occupancy });
      const base = occupancy == null ? 100 : 1 + 8 * (occupancy / 100) ** 2;
      return { routeCode: code, multiplier: Math.max(1, Math.min(1000, occupancy == null ? base : base * (preferredCodes.has(code) ? 0.85 : 1))) };
    });
  const evaluate = (routeCodes: string[]): TrayCapacityDiagnostics => {
    const allCodes = [...new Set(routeCodes.map(routeCode).filter(value => value !== SECONDARY_ROUTE_CODE))];
    const oversized = allCodes.length > ASSESSMENT_CODES || allCodes.some(value => value.length > MAX_NATIVE_ROUTE_CODE_LENGTH);
    const codes = allCodes.filter(value => value.length <= MAX_NATIVE_ROUTE_CODE_LENGTH).slice(0, ASSESSMENT_CODES);
    const assessments = oversized ? codes.map(code => ({ routeCode: code, freeSpacePercent: null, occupancyPercent: null, status: 'unavailable' as const,
      diagnosticCodes: ['CAPACITY_INPUT_LIMIT'] })) : codes.map(assess);
    return trayCapacityDiagnosticsSchema.parse({ schemaVersion: TRAY_CAPACITY_DIAGNOSTICS_VERSION,
      minimumFreeSpacePercent: minimum, effectiveMinimumFreeSpacePercent: effectiveMinimum,
      tolerancePercentagePoints: TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS, occupancySha256, groupCableCount: fallbackGroupIds.length,
      restrictionEnabled,
      blockedRouteCodes: restrictionEnabled ? assessments.filter(value => value.status === 'below-minimum').map(value => value.routeCode) : [],
      unavailableRouteCodes: assessments.filter(value => value.status === 'unavailable').map(value => value.routeCode), trays: assessments,
      ...(oversized ? { policyIssue: 'CAPACITY_INPUT_LIMIT' } : policyIssue ? { policyIssue } : {}) });
  };
  return {
    policy: { enabled: restrictionEnabled, minimumFreeSpacePercent: minimum, effectiveMinimumFreeSpacePercent: effectiveMinimum,
      tolerancePercentagePoints: TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS, ...(policyIssue ? { policyIssue } : {}) },
    minimumFreeSpacePercent: minimum, effectiveMinimumFreeSpacePercent: effectiveMinimum,
    tolerancePercentagePoints: TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS, occupancySha256,
    sequentialRebalance, ...(bundleRoute ? { bundleRoute } : {}), groupKey: sequentialRebalance ? bulkKey ?? cableId : sourceKey ?? cableId,
    groupCableCount: fallbackGroupIds.length, groupCableIds: fallbackGroupIds,
    restrictionEnabled, routeCostMultipliers, parallelPowerTrayOccupancies, sameToGroupKey: toKey ?? cableId,
    sameToGroupCableIds: toGroup.map(value => value.id), preferredCorridors, sourceCorridorPlan, settledSource, evaluate,
    score(routeCodes) {
      const assessment = evaluate(routeCodes), occupancies = assessment.trays.flatMap(value => value.occupancyPercent == null ? [] : [value.occupancyPercent]);
      const sharedSuffixRouteCodes = preferredCorridors.map(value => commonSuffix(orderedCodes(routeCodes), value)).sort((a, b) => b.length - a.length)[0] ?? [];
      return { assessment, bottleneckOccupiedPercent: occupancies.length ? Math.max(...occupancies) : null,
        meanOccupiedPercent: occupancies.length ? occupancies.reduce((total, value) => total + value, 0) / occupancies.length : null,
        knownTrayCount: occupancies.length, unknownTrayCount: assessment.trays.length - occupancies.length, sharedSuffixRouteCodes };
    },
  };
}
