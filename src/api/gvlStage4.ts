import { generateId } from '../utils/generateId';
import { z } from 'zod';
import { canonicalPurposeJson, policyRevisionSchema, policyUuidSchema } from '../../shared/pathfinderPurposePolicy';
import { endpointCurrentScopeSchema, endpointLocationNameSchema, endpointPointSchema } from '../../shared/pathfinderEndpointBindings';
import { cableEndpointCommandSchema, cableEndpointContextHashInput, cableEndpointSdkObjectIdSchema } from '../../shared/pathfinderCableEndpoints';
import { recalculationPreferencesSchema } from '../../shared/pathfinderRecalculation';
import { AUTOMATIC_PAIR_POLICY } from '../../shared/pathfinderAutomaticPair';
import { digestSha256 } from '../utils/sha256';
import { getApiBaseUrl, request } from './http';
import {
  CableEndpointApiError, closePendingCableEndpoint, fetchCableEndpointContext, fetchCableEndpointSelection,
  saveCableEndpoint, verifyCableEndpointReceipt,
  type CableEndpointCommand, type CableEndpointContext, type CableEndpointReceipt,
} from './pathfinderCableEndpoints';

const project = 'da667921-1f13-4c1d-9f87-063d127b98ce';
const resultsHash = '405440ad989e9268e92be4570b3a41e04f65b96cc15169ca0ce49739d2fa2b81';
// This is the digest of the full canonical JSON, independent of the file encoding.
const planHash = '36bd34bfb2474693332ec95d5d851c1e357f426b678f84f9f0a55e5ef35768d1';
const rowSchema = z.object({
  name: endpointLocationNameSchema, locationId: policyUuidSchema, locationRevision: policyRevisionSchema,
  objectIds: z.array(cableEndpointSdkObjectIdSchema).min(1), pointMetres: endpointPointSchema,
  equipmentTag: z.string().min(1), method: z.string().min(1), documentPages: z.array(z.number().int().positive()),
  cables: z.array(z.object({ id: policyUuidSchema, end: z.enum(['from', 'to']), originalName: z.string() }).strict()).min(1),
}).strict();
const packSchema = z.object({
  projectId: z.literal(project), current: endpointCurrentScopeSchema, resultsSha256: z.literal(resultsHash),
  preferences: recalculationPreferencesSchema, rows: z.array(rowSchema).length(279),
  protectedNames: z.array(z.string()).length(75), affectedCableIds: z.array(policyUuidSchema), eligibleCableIds: z.array(policyUuidSchema),
}).strict();
export type GvlStage4Pack = z.infer<typeof packSchema>;
type Row = GvlStage4Pack['rows'][number];
type Source = Row['cables'][number];
type V4 = Extract<CableEndpointCommand, { schemaVersion: 'wfc.pf.cable-endpoint-command.v4' }>;
export type GvlStage4Progress = { assigned: number; total: number; currentName: string | null; impactIds: string[] };
type RunOptions = {
  projectId: string; accountId: string; token: string; pack: unknown;
  onProgress?: (value: GvlStage4Progress) => void; signal?: AbortSignal;
};
type Entry = { cableId: string; end: Source['end']; command: V4; receipt?: CableEndpointReceipt };
const identical = (a: unknown, b: unknown) => canonicalPurposeJson(a) === canonicalPurposeJson(b);
const norm = (s: string) => s.trim().normalize('NFC').toUpperCase();
function requireMatch(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error('GVL244 stage 4: ' + detail);
}

async function canonicalHash(raw: unknown) {
  const bytes = await digestSha256(new TextEncoder().encode(canonicalPurposeJson(raw)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
export async function validateGvlStage4Pack(raw: unknown) {
  requireMatch(await canonicalHash(raw) === planHash, 'The assignment package differs from the verified stage 3 decisions.');
  const pack = packSchema.parse(raw);
  const blocked = new Set(pack.protectedNames.map(norm)), places = new Set<string>();
  for (const row of pack.rows) {
    requireMatch(!blocked.has(norm(row.name)) && !places.has(row.locationId) &&
      row.cables.every(c => norm(c.originalName) === norm(row.name)), 'Invalid approved location ' + row.name);
    places.add(row.locationId);
  }
  requireMatch(pack.preferences.barrierRouting?.scope.projectId === project &&
    pack.preferences.barrierRouting.drillThroughWalls === false, 'The approved barrier policy is missing.');
  return pack;
}

function justification(row: Row) {
  return 'GVL244 stage4 405440ad | ' + row.name + ' -> ' + row.equipmentTag +
    ' | ' + row.method + ' | SDK ' + row.objectIds.join(',') + ' | verified WFC model bounding-box bottom centre' +
    (row.documentPages.length ? ' | P&ID pp. ' + row.documentPages.join(',') : '') + ' | evidence SHA256 ' + resultsHash;
}
function persist(key: string, entry: Entry) {
  const value = JSON.stringify(entry);
  localStorage.setItem(key, value);
  requireMatch(localStorage.getItem(key) === value, 'Unable to persist the operation for recovery.');
}
function readEntry(key: string, row: Row, pack: GvlStage4Pack): Entry | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const entry = JSON.parse(raw) as Entry, c = cableEndpointCommandSchema.parse(entry.command);
  const representative = row.cables.find(s => s.id === entry.cableId && s.end === entry.end);
  requireMatch(c.schemaVersion === 'wfc.pf.cable-endpoint-command.v4' && representative &&
    c.expectedLocationId === row.locationId && c.expectedLocationRevision === row.locationRevision &&
    c.expectedHeadId === null && c.expectedLogicalName === representative.originalName.trim().normalize('NFC') &&
    identical(c.expectedCurrent, pack.current) && c.reason === justification(row) &&
    identical(c.calculation, { preferences: pack.preferences, timeoutMilliseconds: 120000 }) &&
    identical(c.automaticPairPolicy, AUTOMATIC_PAIR_POLICY), 'The saved operation differs from the approved location ' + row.name);
  const selection = c.selection;
  requireMatch(selection.mode === 'object-derived'
    ? selection.sdkObjectId === row.objectIds[0]
    : selection.displaySdkObjectId === row.objectIds[0] && selection.derivation === 'manual-world-point' &&
      selection.displayObjectName === row.equipmentTag && identical(selection.pointProjectMetres, row.pointMetres),
  'The saved object or point differs from the reviewed assignment.');
  return { ...entry, command: c };
}
const transient = (e: unknown) => e instanceof CableEndpointApiError
  ? e.status === 502 || e.status === 503 || e.status === 504 || e.status === 429 || e.code === 'REQUEST_TIMEOUT'
  : e instanceof TypeError;
const stale = (e: unknown) => e instanceof CableEndpointApiError && e.status === 409 && e.outcome === 'refused' &&
  (e.code === 'CABLE_ENDPOINT_CONTEXT_CHANGED' || e.code === 'CABLE_ENDPOINT_COMMAND_CLOSED');
function waitForRetry(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {clearTimeout(timer); reject(signal?.reason ?? new Error('Aborted'));};
    const timer = setTimeout(() => {signal?.removeEventListener('abort', abort); resolve();}, ms);
    signal?.addEventListener('abort', abort, {once:true});
  });
}
async function retry<T>(action: () => Promise<T>, signal?: AbortSignal, isSave = false): Promise<T> {
  for (let n = 0; ; n++) {
    signal?.throwIfAborted();
    try {return await action();}
    catch (error) {
      const uncertainSave = isSave && !(error instanceof CableEndpointApiError && (error.outcome === 'refused' ||
        error.status === 401 || error.status === 403 || error.code === 'INVALID_RESPONSE'));
      if (signal?.aborted || n >= 15 || !(transient(error) || uncertainSave)) throw error;
      await waitForRetry(Math.min(7000, 400 * 2 ** n) + Math.round(Math.random() * 350), signal);
    }
  }
}
async function contextFor(options: RunOptions, pack: GvlStage4Pack, row: Row, registryRevision: string) {
  for (const source of row.cables) {
    const ctx = await retry(() => fetchCableEndpointContext(project, options.token, source.id, source.end, options.signal), options.signal);
    requireMatch(identical(ctx.current, pack.current) && ctx.logicalName === source.originalName.trim().normalize('NFC') &&
      ctx.logicalKey === norm(row.name) && ctx.registryRevision === registryRevision, 'The model, cable, or location registry changed at ' + row.name);
    if (ctx.mto === 'MV') continue;
    requireMatch(ctx.canBind && !ctx.head && ctx.location?.id === row.locationId &&
      ctx.location.revision === row.locationRevision, 'The binding state changed at ' + row.name);
    return ctx;
  }
  throw new Error('No eligible originating cable at ' + row.name);
}
async function proposal(options: RunOptions, ctx: CableEndpointContext, row: Row): Promise<V4['selection']> {
  const sdkObjectId = row.objectIds[0];
  const evidence = (await retry(() => fetchCableEndpointSelection(project, options.token, ctx, sdkObjectId, options.signal), options.signal)).selection;
  if (evidence.status === 'available' && evidence.object && evidence.pointProjectMetres) {
    requireMatch(Math.hypot(...evidence.pointProjectMetres.map((x, i) => x-row.pointMetres[i])) <= 0.001,
      'The current object anchor differs from the verified point at ' + row.name);
    return { mode: 'object-derived', sdkObjectId, object: evidence.object };
  }
  // Same fallback and refusal boundaries as the existing "assign object bottom centre" UI.
  // For coincident source-item duplicates the pinned package records every SDK member;
  // all seven groups have exactly identical bottom centres. WFC stores one display hint.
  const absent = new Set(['SDK_OBJECT_NOT_RETAINED', 'SDK_OBJECT_GEOMETRY_NOT_RETAINED', 'SDK_OBJECT_EQUIPMENT_GEOMETRY_REQUIRED']);
  requireMatch((evidence.status === 'unavailable' || evidence.status === 'unsupported') &&
    evidence.reasonCodes.length > 0 && evidence.reasonCodes.every(c => absent.has(c)),
  'The selected model object is unavailable at ' + row.name);
  return { mode: 'fixed-world', pointProjectMetres: row.pointMetres, derivation: 'manual-world-point',
    displaySdkObjectId: sdkObjectId, displayObjectName: row.equipmentTag };
}

async function refreshedCableContext(options: RunOptions, pack: GvlStage4Pack, row: Row, ref: {
  id:string; end:Source['end']; hash:string; cableRevision:string; registryRevision:string;
}) {
  const ctx = await contextFor(options, pack, row, ref.registryRevision);
  requireMatch(ctx.cableId === ref.id && ctx.end === ref.end && BigInt(ctx.cableWriteRevision) > BigInt(ref.cableRevision) &&
    await canonicalHash(cableEndpointContextHashInput({...ctx, cableWriteRevision:ref.cableRevision})) === ref.hash,
  'Rebuilding the refused command would change more than its originating cable revision at ' + row.name);
  const names = new Set([row.name, ctx.location!.name, ...ctx.location!.aliases].map(norm));
  const {cables} = await retry(() => request<{cables:{projectId:string;id:string;fromLocation:string|null;toLocation:string|null}[]}>(
    '/api/projects/'+project+'/cables', {token:options.token}), options.signal);
  const expected = row.cables.map(s=>JSON.stringify([s.id,s.end,s.originalName])).sort();
  const actual: string[] = [];
  for (const c of cables) {
    requireMatch(c.projectId === project, 'Invalid cable list project');
    for (const [end, value] of [['from',c.fromLocation],['to',c.toLocation]] as const)
      if(value && names.has(norm(value))) actual.push(JSON.stringify([c.id,end,value]));
  }
  requireMatch(identical(expected,actual.sort()), 'The cable membership changed at ' + row.name);
  return ctx;
}

async function prepareEntry(options: RunOptions, pack: GvlStage4Pack, row: Row, initial: CableEndpointContext): Promise<Entry> {
  let ctx = initial;
  for (let attempt = 0; ; attempt++) {
    try {
      const command: V4 = {
        schemaVersion: 'wfc.pf.cable-endpoint-command.v4', idempotencyKey: generateId(),
        expectedContextSha256: ctx.contextSha256, expectedCableWriteRevision: ctx.cableWriteRevision,
        expectedRegistryRevision: ctx.registryRevision, expectedLocationId: row.locationId,
        expectedLocationRevision: row.locationRevision, expectedHeadId: null, expectedLogicalName: ctx.logicalName!,
        expectedCurrent: pack.current, reason: justification(row), selection: await proposal(options, ctx, row), initialFill: null,
        calculation: {preferences: pack.preferences, timeoutMilliseconds: 120000}, automaticPairPolicy: AUTOMATIC_PAIR_POLICY,
      };
      cableEndpointCommandSchema.parse(command);
      return {cableId:ctx.cableId, end:ctx.end, command};
    } catch(error) {
      if (!stale(error) || attempt >= 2) throw error;
      ctx = await refreshedCableContext(options, pack, row, {id:ctx.cableId,end:ctx.end,hash:ctx.contextSha256,
        cableRevision:ctx.cableWriteRevision,registryRevision:ctx.registryRevision});
    }
  }
}

async function execute(options: RunOptions, pack: GvlStage4Pack): Promise<GvlStage4Progress> {
  const impactIds: string[] = [];
  const progress = (currentName: string | null): GvlStage4Progress => ({
    assigned: impactIds.length, total: pack.rows.length, currentName, impactIds: [...impactIds],
  });
  let registryRevision = '2737';
  for (const row of pack.rows) {
    options.signal?.throwIfAborted();
    options.onProgress?.(progress(row.name));
    const key = ['wfc.gvl244.stage4.v1', project, planHash, options.accountId, row.locationId].join(':');
    let entry = readEntry(key, row, pack);
    const recovering = entry !== null;
    if (!entry) {
      const ctx = await contextFor(options, pack, row, registryRevision);
      entry = await prepareEntry(options, pack, row, ctx);
      persist(key, entry);
    }
    requireMatch(entry.command.expectedRegistryRevision === registryRevision, 'A different operation changed the registry sequence.');
    let receipt: CableEndpointReceipt;
    if (entry.receipt) {
      receipt = await verifyCableEndpointReceipt(entry.receipt, project, entry.cableId, entry.end, entry.command, options.accountId);
    } else {
      for (let attempt = 0; ; attempt++) {
        const previous: Entry = entry;
        try {
          receipt = await retry(() => saveCableEndpoint(project, options.token, previous.cableId, previous.end,
            previous.command, options.accountId, options.signal), options.signal, true);
          break;
        } catch (error) {
          if (!stale(error) || attempt >= 2) throw error;
          // Atomically close or recover the exact refused command before allocating a new key.
          const closure = await retry(() => closePendingCableEndpoint(project, options.token, previous.cableId,
            previous.end, previous.command, options.accountId, options.signal), options.signal, true);
          if (closure.status === 'saved') {receipt = closure.receipt; break;}
          const ctx = await refreshedCableContext(options, pack, row, {id:previous.cableId,end:previous.end,
            hash:previous.command.expectedContextSha256,cableRevision:previous.command.expectedCableWriteRevision,registryRevision});
          entry = await prepareEntry(options, pack, row, ctx);
          persist(key, entry);
        }
      }
      persist(key, { ...entry, receipt });
    }
    if (recovering || receipt.binding.duplicate) {
      const {cableId,end}=entry;
      const live = await retry(() => fetchCableEndpointContext(project, options.token, cableId, end, options.signal), options.signal);
      requireMatch(identical(live.current, pack.current) && live.logicalKey === norm(row.name) &&
        live.location?.id === row.locationId && live.location.revision === receipt.binding.locationRevision &&
        live.head?.status === 'confirmed' && live.head.id === receipt.binding.binding.id &&
        live.head.contentSha256 === receipt.binding.binding.contentSha256,
      'The saved assignment is historical. Recheck the current location and model at ' + row.name);
    }
    requireMatch(receipt.locationImpact && receipt.locationId === row.locationId &&
      identical([...new Set(row.cables.map(c => c.id))].sort(), [...receipt.impact.cableIds].sort()),
    'The saved shared location has a different affected cable set: ' + row.name);
    registryRevision = receipt.binding.registryRevision;
    impactIds.push(receipt.locationImpact.id);
  }
  const complete = progress(null);
  options.onProgress?.(complete);
  return complete;
}

export async function runGvlStage4(options: RunOptions): Promise<GvlStage4Progress> {
  requireMatch(options.projectId === project && policyUuidSchema.safeParse(options.accountId).success && options.token,
    'A signed-in WFC administrator and the approved project are required.');
  requireMatch(['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '5181' &&
    new URL(getApiBaseUrl(), location.origin).origin === location.origin, 'Use the local WFC test application on port 5181.');
  const pack = await validateGvlStage4Pack(options.pack);
  return navigator.locks.request('wfc.gvl244.stage4.' + project, { mode: 'exclusive', ifAvailable: true }, async lock => {
    requireMatch(lock, 'The approved batch is already running in another tab.');
    try { return await execute(options, pack); } catch (e) {
      if (e instanceof CableEndpointApiError) throw new Error(e.message + ' [' + (e.status ?? 'network') + ' / ' + e.code + ']');
      throw e;
    }
  });
}
