import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createRuntimeBridge } from '../bridge.mjs';
import { CHANNEL, MAX_PATH_OBJECT_IDS, parseRouting } from '../protocol.mjs';
import { planModelCaptureInput } from '../capture-input.mjs';
import { BARRIER_CAPTURE_ERROR_CODES, BARRIER_CAPTURE_ERROR_MESSAGES } from '../barrier-capture-errors.mjs';
import { BARRIER_MULTIPART_PRODUCER_PROFILE } from '../barrier-multipart-protocol.mjs';

const uuid = index => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const turn = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const routingBindings = (overrides = {}) => ({ schemaVersion: 'wfc.viewer.routing-bindings.v1', modelVersionId: uuid(3), contentFingerprint: 'b'.repeat(64), selectionRevision: '12', aggregateId: null, bindings: [], ...overrides });
const preparationVisibilityScope = { schemaVersion: 'wfc.pf.sdk-display-visibility.v1', basis: 'sdk-display-before-pf-appearance', contentSha256: 'a'.repeat(64) };

function fixture(options = {}) {
  const sent = [], fetches = [], loads = [], listeners = new Set(), states = [];
  let next = 20, identity = { modelVersionId: null, loadId: null };
  const bootstrap = { instanceId: uuid(1), projectId: uuid(2) };
  // Model LAN HTTP: getRandomValues exists but randomUUID is unavailable.
  const window = { location: { origin: 'http://localhost:18085' }, crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
    parent: { postMessage(value, origin) { sent.push({ value, origin }); } },
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn); }, removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); } };
  const facts = { clears: 0, fits: 0, finishes: 0, disposed: 0, shows: [], bindingShows: [], barrierStarts: 0, barrierReads: 0 };
  const handle = { finish() { facts.finishes++; }, prepareIndex: options.prepareIndex ?? (async () => {}),
    clearRoute(clearOptions) { facts.clears++; return options.clearRoute?.(clearOptions); }, fitRoute() { facts.fits++; },
    readRouteGeometry: options.readRouteGeometry,
    showComputedPath({ onSegmentPick, ...value }) { facts.computedPath = structuredClone(value); facts.pickBundleSegment = onSegmentPick; },
    pickPlacementPoint: options.pickPlacementPoint,
    pickPoint: options.pickPoint ?? (async () => ({ objectId: 23, point: [1, 2, 3], derivation: 'picked-surface-point' })),
    readModelObjects: options.readModelObjects ?? (async ({ cursor, query }) => ({ cursor, nextCursor: null, complete: true, query, coordinateFrame: 'world-metres-z-up', metresPerDisplayUnit: 1, globalOffsetMetres: [0, 0, 0], objects: [] })),
    readPreparationObjects: options.readPreparationObjects ?? (async request => ({schemaVersion:request.schemaVersion,mode:request.mode,names:request.names,rootObjectId:request.rootObjectId,cursor:request.cursor,matchingPolicyVersion:'wfc.pf.project-exact-candidates.v3',visibilityScope:{...preparationVisibilityScope},indexedObjectCount:1,propertyScan:null,objects:[],nextCursor:null,complete:true})),
    resolveTrayIdentities: options.resolveTrayIdentities ?? (async request => ({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: request.identities.map(identity => ({ identity, status: 'missing', objectIds: [] })) })),
    readSelection: options.readSelection ?? (async () => ({ coordinateFrame: 'world-metres-z-up', metresPerDisplayUnit: 1, globalOffsetMetres: [0, 0, 0], objects: [] })),
    readObjectGuid: options.readObjectGuid ?? (async () => null),
    readTrayRootSelection: options.readTrayRootSelection ?? (async (_signal, beforeCommit) => { await beforeCommit(); return { objects: [] }; }),
    setPathTransparency: options.setPathTransparency ?? (async (percent, _signal, beforeCommit) => { await beforeCommit(); facts.transparency = percent; }),
    showLocationPoint: options.showLocationPoint ?? (async (point, _signal, beforeCommit) => { await beforeCommit(); facts.locationPoint = point; }),
    showLocation: options.showLocation ?? (async (sdkObjectId, _signal, beforeCommit) => { await beforeCommit(); facts.location = sdkObjectId; }),
    showCadTray: options.showCadTray ?? (async (ids, _signal, beforeCommit) => { await beforeCommit(); facts.cadTray = [...ids]; }),
    showTray: options.showTray ?? (async (sdkObjectIds, _signal, beforeCommit) => { await beforeCommit(); facts.tray = [...sdkObjectIds]; }),
    startModelCapture: options.startModelCapture ?? (async ({ captureId }) => ({ captureId, index: 0, done: false, eventJson: JSON.stringify({ type: 'metadata', captureId }) })),
    readModelCapture: options.readModelCapture ?? (async ({ captureId, index }) => ({ captureId, index, done: true, eventJson: JSON.stringify({ type: 'complete', captureId }) })),
    async startBarrierCapture(...args) { facts.barrierStarts++; return options.startBarrierCapture ? options.startBarrierCapture(...args) : { captureId: args[0].captureId, index: 0, done: false, eventJson: '{}' }; },
    async readBarrierCapture(...args) { facts.barrierReads++; return options.readBarrierCapture ? options.readBarrierCapture(...args) : { captureId: args[0].captureId, index: args[0].index, done: true, eventJson: '{}' }; },
    showRoute: options.showRoute ?? (async (raw, value) => { facts.shows.push(raw); facts.bindingShows.push(value.routingBindings); return { segments: parseRouting(raw).segments.map(() => ({ status: 'found', count: 1, drawable: true })), lineCount: 1, diagnostics: {} }; }) };
  const adapter = { initialize: options.initialize ?? (async () => {}), async load(value) { loads.push(value); return options.load ? options.load(value) : handle; }, dispose() { facts.disposed++; } };
  const fetchImpl = async (url, init) => {
    fetches.push({ url, init });
    if (options.fetchImpl) return options.fetchImpl(url, init);
    if (url.endsWith('/pathfinder-authorization')) return Response.json({ authorized: true, loadId: identity.loadId });
    if (new URL(url).pathname.endsWith('/routing-bindings')) {
      const value = await (typeof options.routingBindings === 'function' ? options.routingBindings() : options.routingBindings ?? routingBindings({ modelVersionId: identity.modelVersionId }));
      return value instanceof Response ? value : Response.json(value);
    }
    return Response.json({ projectId: bootstrap.projectId, ...identity, contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 342, totalBytes: 439007803 });
  };
  const bridge = createRuntimeBridge({ window, bootstrap, adapter, fetchImpl, onState: state => states.push(state), resourceMode: options.resourceMode ?? 'human' });
  const send = (type, payload, overrides = {}, eventOverrides = {}) => {
    if (type === 'LOAD_MODEL') identity = { modelVersionId: overrides.modelVersionId ?? uuid(3), loadId: overrides.loadId ?? uuid(4) };
    const value = { channel: CHANNEL, protocolVersion: 1, ...bootstrap, ...identity, requestId: uuid(next++), type, payload, ...overrides };
    for (const fn of listeners) fn({ data: value, origin: window.location.origin, source: window.parent, ...eventOverrides });
    return value;
  };
  const messages = type => sent.filter(item => item.value.type === type).map(item => item.value);
  const init = async () => { send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' }); await turn(); };
  const loaded = async () => { await init(); const command = send('LOAD_MODEL', { sessionId: uuid(6) }); await turn(); return command; };
  return { bridge, send, sent, messages, init, loaded, facts, fetches, loads, states, listeners, window, handle };
}

test('CAD route membership dispatches only in the current loaded model without requiring properties', async () => {
  const f = fixture(), memberships = [];
  f.handle.cadRoute = (componentId, routeName) => memberships.push({ componentId, routeName });
  await f.loaded();
  const command = f.send('CAD_ROUTE', { componentId: uuid(801), routeName: 'BC903' }); await turn();
  assert.deepEqual(memberships, [{ componentId: uuid(801), routeName: 'BC903' }]);
  assert.deepEqual(f.messages('CAD_ACK').find(value => value.requestId === command.requestId).payload,
    { componentId: uuid(801), phase: 'route', received: 0 });
  f.send('CAD_ROUTE', { componentId: uuid(801), routeName: 'BC027-2' }, { loadId: uuid(999) });
  f.send('CAD_ROUTE', { componentId: uuid(801), routeName: '' }); await turn();
  assert.equal(memberships.length, 1); f.bridge.dispose();
});

test('CAD color dispatches only for the current loaded model and acknowledges the same component', async () => {
  const f = fixture();
  const colors = [];
  f.handle.cadColor = (id, color) => colors.push({ id, color });
  await f.loaded();
  const command = f.send('CAD_COLOR', { componentId: uuid(801), color: '#12aBef' });
  await turn();
  assert.deepEqual(colors, [{ id: uuid(801), color: '#12aBef' }]);
  const ack = f.messages('CAD_ACK').find(value => value.requestId === command.requestId);
  assert.deepEqual(ack.payload, { componentId: uuid(801), phase: 'colored', received: 0 });
  f.send('CAD_COLOR', { componentId: uuid(801), color: '#abcdef' }, { loadId: uuid(999) });
  f.send('CAD_COLOR', { componentId: uuid(801), color: 'red' });
  await turn();
  assert.equal(colors.length, 1);
  f.bridge.dispose();
});

const barrierRequest = () => ({ captureId: uuid(9100), scope: { projectId: uuid(2), modelVersionId: uuid(3), contentFingerprint: 'b'.repeat(64),
  selectionRevision: '12', captureFrameId: uuid(9101), captureFrameSha256: 'd'.repeat(64), coordinateFrame: 'canonical-world-metres' }, selectedParents: [{
  selectionId: uuid(9102), kind: 'wall', objectId: 'dbid:23', dbId: 23, externalId: null, name: 'Selected wall', identityBasis: 'version-local-only', inclusion: 'own-and-all-descendant-fragments' }] });
const descriptorResponse = () => Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64),
  supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 });

const multipartStatus = () => ({ intentId: uuid(9201), sessionRevision: '0', state: 'admitted', counts: { pages: 0, seals: 0, parts: 0 },
  roots: { nodes: null, fragments: null, 'geometry-ranges': null, plan: null }, qualification: 'NOT_MEASURED', geometryValidation: 'NOT_VALIDATED', authority: 'none' });
const multipartStart = () => ({ intentId: uuid(9201), expectedSessionRevision: '0', scopeSha256: 'a'.repeat(64), profileSha256: 'b'.repeat(64), producerProfile: BARRIER_MULTIPART_PRODUCER_PROFILE });

const identityRequest = () => ({ schemaVersion: 'wfc.pf.tray-identity-request.v1', identities: [{ externalId: null, guid: '7586ffbb-1d0a-5942-b687-06884123c866', sourceFile: '01-50_MSR_Kabeltassen.dwg' }] });

test('tray identity matching is authorized before and after reading and preserves model appearance', async () => {
  let calls = 0; const f = fixture({ resolveTrayIdentities: async request => { calls++; return { schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: request.identities.map(identity => ({ identity, status: 'ambiguous', objectIds: [23, 24] })) }; } });
  await f.loaded(); f.send('RESOLVE_TRAY_IDENTITIES', identityRequest()); await turn();
  assert.equal(calls, 1); assert.equal(f.fetches.filter(value => value.url.endsWith('/pathfinder-authorization')).length, 2);
  assert.deepEqual(f.messages('TRAY_IDENTITIES')[0].payload.matches[0].objectIds, [23, 24]);
  assert.equal(f.facts.clears, 0); assert.equal(f.facts.fits, 0); assert.equal(f.facts.finishes, 0); f.bridge.dispose();
});

test('tray identity matching withholds IDs after authorization loss or cancellation during SDK work', async () => {
  for (const cancel of [false, true]) {
    const wait = deferred(); let checks = 0;
    const f = fixture({ resolveTrayIdentities: () => wait.promise, fetchImpl: async url => url.endsWith('/pathfinder-authorization')
      ? ++checks === 2 && !cancel ? new Response(null, { status: 403 }) : Response.json({ authorized: true, loadId: uuid(4) }) : descriptorResponse() });
    await f.loaded(); const request = identityRequest(), command = f.send('RESOLVE_TRAY_IDENTITIES', request); await turn();
    if (cancel) { f.send('CANCEL_REQUEST', { targetRequestId: command.requestId }); await turn(); }
    wait.resolve({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: request.identities.map(identity => ({ identity, status: 'unique', objectIds: [23] })) }); await turn();
    assert.equal(f.messages('TRAY_IDENTITIES').length, 0);
    if (!cancel) assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED');
    f.bridge.dispose();
  }
});

test('tray identity metadata failures are recoverable and do not reveal SDK details', async () => {
  for (const code of ['TRAY_IDENTITY_READ_FAILED', 'TRAY_IDENTITY_SCOPE_INVALID', 'TRAY_IDENTITY_RESULT_INVALID', 'TRAY_IDENTITY_TIMEOUT', 'TRAY_IDENTITY_INDEX_LIMIT', 'TRAY_IDENTITY_ROW_LIMIT']) {
    const f = fixture({ resolveTrayIdentities: async () => { throw Object.assign(new Error('Private GUID file path'), { code }); } });
    await f.loaded(); f.send('RESOLVE_TRAY_IDENTITIES', identityRequest()); await turn();
    assert.equal(f.messages('ERROR').at(-1).payload.code, code);
    assert.ok(!f.messages('ERROR').at(-1).payload.message.includes('Private')); assert.equal(f.states.at(-1).phase, 'loaded');
    assert.equal(f.facts.finishes, 0); f.bridge.dispose();
  }
});

test('tray identity reads reject initial access loss, wrong identity and producer mode before SDK work', async () => {
  for (const mode of ['denied', 'wrong-load', 'wrong-model', 'wrong-project', 'producer']) {
    let reads = 0;
    const f = fixture({ resourceMode: mode === 'producer' ? 'producer' : 'human',
      ...(mode === 'denied' ? { fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? new Response(null, { status: 403 }) : descriptorResponse() } : {}),
      resolveTrayIdentities: async () => { reads++; } });
    await f.loaded();
    f.send('RESOLVE_TRAY_IDENTITIES', identityRequest(), mode === 'wrong-load' ? { loadId: uuid(9901) } : mode === 'wrong-model'
      ? { modelVersionId: uuid(9902) } : mode === 'wrong-project' ? { projectId: uuid(9903) } : {});
    await turn(); assert.equal(reads, 0); assert.equal(f.messages('TRAY_IDENTITIES').length, 0); f.bridge.dispose();
  }
});

test('tray-root metadata reads are admin-authorized before and after SDK work and return only exact IDs', async () => {
  let reads = 0;
  const f = fixture({ readSelection: () => { throw Error('Rich endpoint metadata must not be read.'); },
    readTrayRootSelection: async (_signal, beforeCommit) => { reads++; await beforeCommit(); return { objects: [{ objectId: 23 }] }; } });
  await f.loaded(); f.send('READ_TRAY_ROOT_SELECTION', {}); await turn();
  assert.equal(reads, 1); assert.deepEqual(f.messages('TRAY_ROOT_SELECTION').at(-1).payload, { objects: [{ objectId: 23 }] });
  assert.equal(f.fetches.filter(value => value.url.endsWith('/pathfinder-authorization')).length, 2);
  assert.equal(f.facts.clears, 0); assert.equal(f.facts.finishes, 0); f.bridge.dispose();
});

test('tray-root metadata cannot return IDs after authorization is revoked before or after SDK work', async () => {
  for (const rejectAt of [1, 2]) {
    let checks = 0, reads = 0;
    const f = fixture({ readTrayRootSelection: async (_signal, beforeCommit) => { reads++; await beforeCommit(); return { objects: [{ objectId: 23 }] }; },
      fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? ++checks === rejectAt
        ? new Response(null, { status: 403 }) : Response.json({ authorized: true, loadId: uuid(4) }) : descriptorResponse() });
    await f.loaded(); f.send('READ_TRAY_ROOT_SELECTION', {}); await turn();
    assert.equal(reads, rejectAt === 1 ? 0 : 1); assert.equal(f.messages('TRAY_ROOT_SELECTION').length, 0);
    assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); assert.equal(f.states.at(-1).phase, 'error'); f.bridge.dispose();
  }
});

test('tray-root local selection refusals retain the loaded model and raw private details remain local', async () => {
  for (const code of ['TRAY_ROOT_SELECTION_UNAVAILABLE', 'TRAY_ROOT_SELECTION_TOO_LARGE', 'TRAY_ROOT_SELECTION_CHANGED']) {
    let failed = false;
    const f = fixture({ readTrayRootSelection: async (_signal, beforeCommit) => {
      if (!failed) { failed = true; throw Object.assign(Error('private SDK details'), { code }); }
      await beforeCommit(); return { objects: [{ objectId: 24 }] };
    } });
    await f.loaded(); f.send('READ_TRAY_ROOT_SELECTION', {}); await turn();
    assert.equal(f.messages('ERROR').at(-1).payload.code, code); assert.equal(f.states.at(-1).phase, 'loaded');
    assert.equal(f.facts.finishes, 0); assert.equal(JSON.stringify(f.sent).includes('private SDK details'), false);
    f.send('READ_TRAY_ROOT_SELECTION', {}); await turn(); assert.deepEqual(f.messages('TRAY_ROOT_SELECTION').at(-1).payload.objects, [{ objectId: 24 }]);
    f.bridge.dispose();
  }
});

test('cancelled tray-root metadata cannot return late IDs or act on a replacement load', async () => {
  for (const stop of ['cancel', 'clear', 'reload']) {
    const read = deferred();
    const f = fixture({ readTrayRootSelection: async (_signal, beforeCommit) => { await read.promise; await beforeCommit(); return { objects: [{ objectId: 23 }] }; } });
    await f.loaded(); const command = f.send('READ_TRAY_ROOT_SELECTION', {}); await turn();
    if (stop === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    else if (stop === 'clear') f.send('CLEAR_ROUTE', { reason: 'user' });
    else f.send('LOAD_MODEL', { sessionId: uuid(7) }, { loadId: uuid(8) });
    await turn(); read.resolve(); await turn();
    assert.equal(f.messages('TRAY_ROOT_SELECTION').length, 0); f.bridge.dispose();
  }
});

test('location display is protected and acknowledges the exact target without retiring the committed route', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(9800);
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [2] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn();
  const committed = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  const clears = f.facts.clears, authorizations = f.fetches.filter(x => x.url.endsWith('/pathfinder-authorization')).length;
  const command = f.send('SHOW_LOCATION', { sdkObjectId: 23 }); await turn();
  assert.equal(f.facts.location, 23); assert.equal(f.facts.clears, clears);
  assert.deepEqual(f.messages('LOCATION_SHOWN').at(-1), { ...command, type: 'LOCATION_SHOWN' });
  assert.equal(f.fetches.filter(x => x.url.endsWith('/pathfinder-authorization')).length, authorizations + 2);
  f.send('ZOOM_ROUTE', { routeRequestId: committed.requestId }); await turn();
  assert.equal(f.facts.fits, 1); assert.equal(f.messages('ERROR').length, 0); f.bridge.dispose();
});

test('hiding endpoint focus keeps a committed route available for zoom', async () => {
  let hidden = 0;
  const f = fixture();
  f.handle.hideLocation = () => { hidden++; };
  await f.loaded();
  const pathId = uuid(9800);
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [2] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn();
  const committed = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  const clears = f.facts.clears;
  const command = f.send('HIDE_LOCATION', {}); await turn();
  assert.equal(hidden, 1);
  assert.equal(f.facts.clears, clears);
  assert.deepEqual(f.messages('LOCATION_HIDDEN').at(-1), { ...command, type: 'LOCATION_HIDDEN' });
  f.send('ZOOM_ROUTE', { routeRequestId: committed.requestId }); await turn();
  assert.equal(f.facts.fits, 1);
  assert.equal(f.messages('ERROR').length, 0);
  f.bridge.dispose();
});

test('location display passes every group member to the adapter and echoes its exact bounded request',async()=>{
  let target;
  const f=fixture({showLocation:async(id,_signal,beforeCommit,ids)=>{await beforeCommit();target={id,ids};}});
  const ids=Array.from({length:4096},(_,at)=>at+23);
  await f.loaded();const command=f.send('SHOW_LOCATION',{sdkObjectId:23,sdkObjectIds:ids});await turn();
  assert.deepEqual(target,{id:23,ids});
  assert.deepEqual(f.messages('LOCATION_SHOWN').at(-1),{...command,type:'LOCATION_SHOWN'});
  assert.equal(f.messages('ERROR').length,0);f.bridge.dispose();
});

test('tray preview carries orange opt-in without changing ordinary tray inspection', async () => {
  const calls = [];
  const f = fixture({ showTray: async (ids, _signal, beforeCommit, highlight) => { await beforeCommit(); calls.push([ids, highlight]); } });
  await f.loaded();
  const plain = f.send('SHOW_TRAY', { sdkObjectIds: [23] }); await turn();
  const highlight = f.send('SHOW_TRAY', { sdkObjectIds: [24], highlight: true }); await turn();
  assert.deepEqual(calls, [[[23], false], [[24], true]]);
  assert.deepEqual(f.messages('TRAY_SHOWN').slice(-2), [plain, highlight].map(message => ({ ...message, type: 'TRAY_SHOWN' })));
  f.bridge.dispose();
});

test('tray display retires old route ownership while the adapter controls appearance and selection', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(9800);
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [2] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn();
  const committed = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  const clears = f.facts.clears, authorizations = f.fetches.filter(x => x.url.endsWith('/pathfinder-authorization')).length;
  const command = f.send('SHOW_TRAY', { sdkObjectIds: [23, 24] }); await turn();
  assert.deepEqual(f.facts.tray, [23, 24]); assert.equal(f.facts.clears, clears);
  assert.deepEqual(f.messages('TRAY_SHOWN').at(-1), { ...command, type: 'TRAY_SHOWN' });
  assert.equal(f.fetches.filter(x => x.url.endsWith('/pathfinder-authorization')).length, authorizations + 2);
  f.send('ZOOM_ROUTE', { routeRequestId: committed.requestId }); await turn();
  assert.equal(f.facts.fits, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'NO_DRAWABLE_ROUTE');
  const hidden = f.send('CLEAR_ROUTE', { reason: 'user' }); await turn();
  assert.deepEqual(f.messages('ROUTE_CLEARED').at(-1), { ...hidden, type: 'ROUTE_CLEARED', payload: {} });
  assert.equal(f.facts.clears, clears + 1); f.bridge.dispose();
});

test('tray authorization is rechecked immediately before reveal after asynchronous preparation', async () => {
  let calls = 0, displayed = 0; const wait = deferred();
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization')
    ? ++calls === 1 ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 }) : descriptorResponse(),
  showTray: async (_ids, _signal, beforeCommit) => { await wait.promise; await beforeCommit(); displayed++; } });
  await f.loaded(); f.send('SHOW_TRAY', { sdkObjectIds: [23, 24] }); await turn();
  assert.equal(calls, 1); wait.resolve(); await turn();
  assert.equal(displayed, 0); assert.equal(f.messages('TRAY_SHOWN').length, 0);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});

test('tray commands reject initial access loss, wrong scope and producer mode before display', async () => {
  for (const mode of ['denied', 'wrong-load', 'wrong-model', 'producer']) {
    let displayed = 0;
    const f = fixture({ resourceMode: mode === 'producer' ? 'producer' : 'human',
      ...(mode === 'denied' ? { fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? new Response(null, { status: 403 }) : descriptorResponse() } : {}),
      showTray: async () => { displayed++; } });
    await f.loaded(); f.send('SHOW_TRAY', { sdkObjectIds: [23, 24] }, mode === 'wrong-load' ? { loadId: uuid(9901) } : mode === 'wrong-model' ? { modelVersionId: uuid(9902) } : {}); await turn();
    assert.equal(displayed, 0); assert.equal(f.messages('TRAY_SHOWN').length, 0); f.bridge.dispose();
  }
});

test('cancel, clear, route replacement and load replacement retire delayed tray display', async () => {
  for (const action of ['cancel', 'clear', 'route', 'load']) {
    let displayed = 0, operationSignal; const wait = deferred();
    const f = fixture({ showTray: async (_ids, signal, beforeCommit) => { operationSignal = signal; await wait.promise; await beforeCommit(); displayed++; } });
    await f.loaded(); const command = f.send('SHOW_TRAY', { sdkObjectIds: [23, 24] }); await turn();
    if (action === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    else if (action === 'clear') f.send('CLEAR_ROUTE', { reason: 'user' });
    else if (action === 'route') f.send('SHOW_ROUTE', { rawRouting: '/BC1', source: 'manual', cableId: null });
    else f.send('LOAD_MODEL', { sessionId: uuid(7) }, { loadId: uuid(8) });
    await turn(); assert.equal(operationSignal.aborted, true); wait.resolve(); await turn();
    assert.equal(displayed, 0); assert.equal(f.messages('TRAY_SHOWN').length, 0); f.bridge.dispose();
  }
});

test('missing tray roots remain recoverable and do not unload the model or leak SDK detail', async () => {
  const f = fixture({ showTray: async () => { throw Object.assign(Error('private SDK detail'), { code: 'TRAY_UNAVAILABLE' }); } });
  await f.loaded(); f.send('SHOW_TRAY', { sdkObjectIds: [23, 24] }); await turn();
  assert.equal(f.facts.finishes, 0); assert.equal(f.states.at(-1).phase, 'loaded');
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'TRAY_UNAVAILABLE');
  assert.doesNotMatch(f.messages('ERROR').at(-1).payload.message, /private/); f.bridge.dispose();
});

test('location authorization is rechecked immediately before reveal after asynchronous preparation', async () => {
  let calls = 0, displayed = 0; const wait = deferred();
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization')
    ? ++calls === 1 ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 }) : descriptorResponse(),
  showLocation: async (_id, _signal, beforeCommit) => { await wait.promise; await beforeCommit(); displayed++; } });
  await f.loaded(); f.send('SHOW_LOCATION', { sdkObjectId: 23 }); await turn();
  assert.equal(calls, 1); wait.resolve(); await turn();
  assert.equal(displayed, 0); assert.equal(f.messages('LOCATION_SHOWN').length, 0);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});

test('location commands reject initial access loss, wrong scope and producer mode without display work', async () => {
  for (const mode of ['denied', 'wrong-load', 'wrong-model', 'producer']) {
    let displayed = 0;
    const f = fixture({ resourceMode: mode === 'producer' ? 'producer' : 'human',
      ...(mode === 'denied' ? { fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? new Response(null, { status: 403 }) : descriptorResponse() } : {}),
      showLocation: async () => { displayed++; } });
    await f.loaded(); f.send('SHOW_LOCATION', { sdkObjectId: 23 }, mode === 'wrong-load' ? { loadId: uuid(9901) } : mode === 'wrong-model' ? { modelVersionId: uuid(9902) } : {}); await turn();
    assert.equal(displayed, 0); assert.equal(f.messages('LOCATION_SHOWN').length, 0); f.bridge.dispose();
  }
});

test('cancel, route replacement and load replacement retire delayed location preparation', async () => {
  for (const action of ['cancel', 'route', 'load']) {
    let displayed = 0, operationSignal; const wait = deferred();
    const f = fixture({ showLocation: async (_id, signal, beforeCommit) => { operationSignal = signal; await wait.promise; await beforeCommit(); displayed++; } });
    await f.loaded(); const command = f.send('SHOW_LOCATION', { sdkObjectId: 23 }); await turn();
    if (action === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    else if (action === 'route') f.send('CLEAR_ROUTE', { reason: 'selection' });
    else f.send('LOAD_MODEL', { sessionId: uuid(6) }, { loadId: uuid(9903) });
    await turn(); assert.equal(operationSignal.aborted, true); wait.resolve(); await turn();
    assert.equal(displayed, 0); assert.equal(f.messages('LOCATION_SHOWN').length, 0); f.bridge.dispose();
  }
});

test('a missing location object is recoverable and does not clear model or route', async () => {
  const f = fixture({ showLocation: async () => { throw Object.assign(Error('private object detail'), { code: 'LOCATION_UNAVAILABLE' }); } });
  await f.loaded(); const clears = f.facts.clears;
  f.send('SHOW_LOCATION', { sdkObjectId: 23 }); await turn();
  assert.equal(f.facts.clears, clears); assert.equal(f.facts.finishes, 0); assert.equal(f.states.at(-1).phase, 'loaded');
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'LOCATION_UNAVAILABLE');
  assert.doesNotMatch(f.messages('ERROR').at(-1).payload.message, /private/); f.bridge.dispose();
});

test('multipart start/status/cancel/reconcile are small protected controls and do not change route appearance', async () => {
  const f = fixture(); await f.loaded(); const seen = [];
  for (const method of ['startBarrierMultipart', 'statusBarrierMultipart', 'cancelBarrierMultipart', 'reconcileBarrierMultipart']) f.handle[method] = async (...args) => { seen.push([method, args]); return multipartStatus(); };
  f.send('START_BARRIER_MULTIPART', multipartStart()); await turn();
  for (const type of ['STATUS_BARRIER_MULTIPART', 'CANCEL_BARRIER_MULTIPART', 'RECONCILE_BARRIER_MULTIPART']) { f.send(type, { intentId: uuid(9201) }); await turn(); }
  assert.equal(f.messages('BARRIER_MULTIPART_STATUS').length, 4); assert.equal(seen.length, 4);
  assert.equal(typeof seen[0][1][1].open, 'function'); assert.equal(f.facts.clears, 0);
  assert.equal(f.fetches.filter(x => x.url.endsWith('/pathfinder-authorization')).length, 8);
  assert.ok(f.messages('BARRIER_MULTIPART_STATUS').every(x => x.payload.authority === 'none')); f.bridge.dispose();
});
test('multipart initial authorization refusal prevents every producer operation', async () => {
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? new Response(null, { status: 403 }) : descriptorResponse() }); await f.loaded();
  let calls = 0; f.handle.startBarrierMultipart = async () => { calls++; return multipartStatus(); };
  f.send('START_BARRIER_MULTIPART', multipartStart()); await turn();
  assert.equal(calls, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});
test('multipart background failure stays recoverable but model change stays terminal', async () => {
  for (const code of ['BARRIER_MULTIPART_RECONCILE_REQUIRED', 'BARRIER_MULTIPART_GEOMETRY_UNAVAILABLE', 'MODEL_SELECTION_CHANGED']) {
    const f = fixture(); await f.loaded(); f.handle.statusBarrierMultipart = async () => { throw Object.assign(Error('private geometry'), { code }); };
    f.send('STATUS_BARRIER_MULTIPART', { intentId: uuid(9201) }); await turn();
    assert.equal(f.states.at(-1).phase, code === 'MODEL_SELECTION_CHANGED' ? 'error' : 'loaded');
    assert.equal(JSON.stringify(f.sent).includes('private geometry'), false); assert.equal(f.facts.finishes, 0); f.bridge.dispose();
  }
});
test('calculation-only producer iframe cannot acquire manual barrier authoring controls', async () => {
  const f = fixture({ resourceMode: 'producer' }); await f.loaded(); let calls = 0;
  f.handle.startBarrierMultipart = async () => { calls++; return multipartStatus(); };
  f.send('START_BARRIER_MULTIPART', multipartStart()); await turn();
  assert.equal(calls, 0); assert.equal(f.messages('BARRIER_MULTIPART_STATUS').length, 0); f.bridge.dispose();
});
test('multipart polling reserves the unchanged replay tail for cancellation and exact reconciliation', async () => {
  const f = fixture(); await f.loaded();
  f.handle.statusBarrierMultipart = f.handle.cancelBarrierMultipart = f.handle.reconcileBarrierMultipart = async () => multipartStatus();
  while (f.bridge.getState().requests < 4000) { f.send('STATUS_BARRIER_MULTIPART', { intentId: uuid(9201) }); await turn(); }
  for (let i = 0; i < 150; i++) f.send('STATUS_BARRIER_MULTIPART', { intentId: uuid(9201) });
  await turn(); assert.equal(f.bridge.getState().requests, 4000);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'BARRIER_MULTIPART_CONTROL_LIMIT');
  const before = f.messages('BARRIER_MULTIPART_STATUS').length;
  f.send('CANCEL_BARRIER_MULTIPART', { intentId: uuid(9201) }); await turn();
  f.send('RECONCILE_BARRIER_MULTIPART', { intentId: uuid(9201) }); await turn();
  assert.equal(f.messages('BARRIER_MULTIPART_STATUS').length, before + 2); assert.ok(f.bridge.getState().requests < 4096); f.bridge.dispose();
});

test('barrier capture authorizes every extracted part before and after its SDK wait', async () => {
  const f = fixture(); await f.loaded(); const input = barrierRequest();
  f.send('START_BARRIER_CAPTURE', input); await turn(); f.send('READ_BARRIER_CAPTURE', { captureId: input.captureId, index: 1 }); await turn();
  assert.equal(f.facts.barrierStarts, 1); assert.equal(f.facts.barrierReads, 1); assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 2);
  const authorizations = f.fetches.filter(value => value.url.endsWith('/pathfinder-authorization')); assert.equal(authorizations.length, 4);
  assert.ok(authorizations.every(value => value.init.credentials === 'same-origin' && value.init.cache === 'no-store' && value.init.redirect === 'error'));
  f.bridge.dispose();
});

test('completed large barrier starts retain replay identity without retaining selection arrays', async () => {
  const f = fixture(); await f.loaded();
  const input = barrierRequest();
  input.selectedParents = Array.from({ length: 2048 }, (_, at) => ({ ...input.selectedParents[0], selectionId: uuid(10000 + at),
    dbId: at + 1, objectId: 'dbid:' + (at + 1), name: 'Wall ' + at }));
  for (let at = 0; at < 12; at++) {
    const start = f.send('START_BARRIER_CAPTURE', { ...input, captureId: uuid(15000 + at) }); await turn();
    assert.equal(f.bridge.getState().retainedBarrierParents, 0);
    assert.equal(start.payload.selectedParents.length, 2048);
    const starts = f.facts.barrierStarts; f.send(start.type, start.payload, start); await turn();
    assert.equal(f.facts.barrierStarts, starts);
    f.send('CANCEL_REQUEST', { targetRequestId: start.requestId });
    assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'already-finished');
  }
  assert.equal(f.facts.barrierStarts, 12); assert.equal(f.messages('ERROR').length, 0); f.bridge.dispose();
});

test('cancelled large barrier starts preserve in-flight scope and suppress late replies before releasing replay payload', async () => {
  const pending = deferred(); let observed;
  const f = fixture({ startBarrierCapture: (input, signal) => { observed = { input, signal }; return pending.promise; } });
  await f.loaded(); const input = barrierRequest();
  input.selectedParents = Array.from({ length: 2048 }, (_, at) => ({ ...input.selectedParents[0], selectionId: uuid(10000 + at), dbId: at + 1, objectId: 'dbid:' + (at + 1) }));
  const start = f.send('START_BARRIER_CAPTURE', input); await turn();
  assert.equal(f.bridge.getState().retainedBarrierParents, 2048);
  f.send('CANCEL_REQUEST', { targetRequestId: start.requestId });
  assert.equal(observed.signal.aborted, true); assert.equal(observed.input.selectedParents.length, 2048);
  pending.resolve({ captureId: input.captureId, index: 0, done: false, eventJson: '{}' }); await turn();
  assert.equal(f.bridge.getState().retainedBarrierParents, 0);
  assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0);
  f.send('CANCEL_REQUEST', { targetRequestId: start.requestId });
  assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'already-finished'); f.bridge.dispose();
});

test('barrier completion, extraction refusal and cancellation preserve selection while explicit Clear still deselects', async () => {
  for (const outcome of ['complete', 'start-refusal', 'read-refusal', 'cancel-start', 'cancel-read']) {
    let selectedIds = [23, 24]; const gate = deferred();
    const f = fixture({
      clearRoute: options => { if (!options?.preserveSelection) selectedIds = []; },
      startBarrierCapture: async ({ captureId }) => {
        if (outcome === 'start-refusal') throw Object.assign(Error('unavailable geometry'), { code: 'BARRIER_CAPTURE_GEOMETRY_NOT_RESIDENT' });
        if (outcome === 'cancel-start') await gate.promise;
        return { captureId, index: 0, done: false, eventJson: '{}' };
      },
      readBarrierCapture: async ({ captureId, index }) => {
        if (outcome === 'read-refusal') throw Object.assign(Error('unavailable geometry'), { code: 'BARRIER_CAPTURE_GEOMETRY_BECAME_UNAVAILABLE' });
        if (outcome === 'cancel-read') await gate.promise;
        return { captureId, index, done: true, eventJson: '{}' };
      },
    });
    try {
      await f.loaded(); const input = barrierRequest();
      f.send('CLEAR_ROUTE', { reason: 'selection', preserveCamera: true, preserveSelection: true }); await turn();
      let command = f.send('START_BARRIER_CAPTURE', input); await turn();
      assert.deepEqual(selectedIds, [23, 24], outcome);
      if (['complete', 'read-refusal', 'cancel-read'].includes(outcome)) {
        command = f.send('READ_BARRIER_CAPTURE', { captureId: input.captureId, index: 1 }); await turn();
      }
      if (outcome.startsWith('cancel-')) {
        f.send('CANCEL_REQUEST', { targetRequestId: command.requestId }); await turn(); gate.resolve(); await turn();
        assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'cancelled');
      }
      assert.deepEqual(selectedIds, [23, 24], outcome);
      if (outcome === 'complete') assert.equal(f.messages('BARRIER_CAPTURE_EVENT').at(-1).payload.done, true);
      if (outcome.endsWith('refusal')) assert.ok(f.messages('ERROR').at(-1).payload.code.startsWith('BARRIER_CAPTURE_GEOMETRY_'));
      f.send('CLEAR_ROUTE', { reason: 'user', preserveCamera: true }); await turn();
      assert.deepEqual(selectedIds, [], 'Explicit user Clear still deselects');
    } finally { gate.resolve(); f.bridge.dispose(); }
  }
});

test('barrier deadline cleanup retains selection and suppresses a late SDK reply', async t => {
  let selectedIds = [23, 24]; const gate = deferred();
  const f = fixture({ clearRoute: options => { if (!options?.preserveSelection) selectedIds = []; },
    startBarrierCapture: async ({ captureId }) => { await gate.promise; return { captureId, index: 0, done: false, eventJson: '{}' }; } });
  t.after(() => f.bridge.dispose()); await f.loaded(); t.mock.timers.enable({ apis: ['setTimeout'] });
  f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
  t.mock.timers.tick(300000); await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'BARRIER_CAPTURE_DEADLINE'); assert.deepEqual(selectedIds, [23, 24]);
  gate.resolve(); await turn(); assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.deepEqual(selectedIds, [23, 24]);
});

test('replacement barrier capture keeps selection when the old SDK operation settles', async () => {
  let selectedIds = [23, 24], starts = 0; const gate = deferred();
  const f = fixture({ clearRoute: options => { if (!options?.preserveSelection) selectedIds = []; },
    startBarrierCapture: async ({ captureId }) => { if (++starts === 1) await gate.promise; return { captureId, index: 0, done: false, eventJson: '{}' }; } });
  try {
    await f.loaded(); const first = barrierRequest(), replacement = { ...barrierRequest(), captureId: uuid(9199) };
    f.send('START_BARRIER_CAPTURE', first); await turn(); f.send('START_BARRIER_CAPTURE', replacement); await turn();
    gate.resolve(); await turn();
    assert.deepEqual(selectedIds, [23, 24]);
    assert.deepEqual(f.messages('BARRIER_CAPTURE_EVENT').map(event => event.payload.captureId), [replacement.captureId]);
    f.send('READ_BARRIER_CAPTURE', { captureId: replacement.captureId, index: 1 }); await turn();
    assert.equal(f.messages('BARRIER_CAPTURE_EVENT').at(-1).payload.done, true); assert.deepEqual(selectedIds, [23, 24]);
  } finally { gate.resolve(); f.bridge.dispose(); }
});

test('recoverable barrier diagnostics retain the loaded footer and session without transporting raw errors', async () => {
  for (const code of BARRIER_CAPTURE_ERROR_CODES.filter(value => value !== 'BARRIER_CAPTURE_MODEL_CHANGED')) {
    const f = fixture({ startBarrierCapture: async () => { throw Object.assign(Error('private model geometry'), { code }); } });
    await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
    assert.equal(f.messages('ERROR').at(-1).payload.code, code);
    assert.equal(f.messages('ERROR').at(-1).payload.message, BARRIER_CAPTURE_ERROR_MESSAGES[code]);
    assert.equal(f.states.at(-1).phase, 'loaded'); assert.equal(f.bridge.getState().phase, 'loaded');
    assert.equal(f.facts.finishes, 0); assert.equal(f.facts.disposed, 0); assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0);
    assert.equal(JSON.stringify(f.sent).includes('private model geometry'), false);
    f.send('READ_SELECTION', {}); await turn(); assert.equal(f.messages('MODEL_SELECTION').length, 1); f.bridge.dispose();
  }
});
test('model, authority and resource failures during barrier capture retain their terminal footer classification', async () => {
  for (const code of ['BARRIER_CAPTURE_MODEL_CHANGED', 'MODEL_SELECTION_CHANGED', 'ACCESS_REVOKED', 'RESOURCE_FAILED']) {
    const f = fixture({ startBarrierCapture: async () => { throw Object.assign(Error('private reason'), { code }); } });
    await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
    assert.equal(f.messages('ERROR').at(-1).payload.code, code); assert.equal(f.states.at(-1).phase, 'error');
    assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.equal(JSON.stringify(f.sent).includes('private reason'), false); f.bridge.dispose();
  }
});

test('capture cleanup failure cannot replace the original geometry or authority refusal', async () => {
  for (const code of ['BARRIER_CAPTURE_GEOMETRY_NOT_RESIDENT', 'BARRIER_CAPTURE_TRIANGLE_LIMIT', 'ACCESS_REVOKED', 'RESOURCE_FAILED']) {
    let extractionStarted = false;
    const warnings = [];
    const f = fixture({ startBarrierCapture: async () => {
      extractionStarted = true; throw Object.assign(Error('private://original-geometry'), { code });
    }, clearRoute: () => {
      if (extractionStarted) throw Object.assign(Error('private://cleanup-material'), { code: 'APPEARANCE_RESTORE_FAILED' });
    } });
    f.window.console = { warn: (...args) => warnings.push(args) };
    await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
    assert.equal(f.messages('ERROR').length, 1);
    assert.equal(f.messages('ERROR')[0].payload.code, code);
    assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0);
    assert.equal(f.states.at(-1).phase, code.startsWith('BARRIER_CAPTURE_') ? 'loaded' : 'error');
    assert.deepEqual(warnings, [['WFC capture cleanup failed', { code: 'APPEARANCE_RESTORE_FAILED' }]]);
    assert.equal(JSON.stringify([f.sent, warnings]).includes('private://'), false);
    extractionStarted = false;
    f.send('CLEAR_ROUTE', { reason: 'user' }); await turn();
    assert.equal(f.messages('ROUTE_CLEARED').length, 1);
    f.bridge.dispose();
  }
});
test('barrier capture initial admin refusal prevents all SDK work', async () => {
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? new Response(null, { status: 403 }) : descriptorResponse() });
  await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
  assert.equal(f.facts.barrierStarts, 0); assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});
test('barrier capture role loss during SDK extraction suppresses all extracted geometry', async () => {
  const pending = deferred(); let authorization = 0;
  const f = fixture({ startBarrierCapture: () => pending.promise, fetchImpl: async url => url.endsWith('/pathfinder-authorization')
    ? ++authorization === 1 ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 }) : descriptorResponse() });
  await f.loaded(); const input = barrierRequest(); f.send('START_BARRIER_CAPTURE', input); await turn(); assert.equal(f.facts.barrierStarts, 1);
  pending.resolve({ captureId: input.captureId, index: 0, done: false, eventJson: '{"privateGeometry":"must not escape"}' }); await turn();
  assert.equal(authorization, 2); assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.equal(JSON.stringify(f.sent).includes('privateGeometry'), false);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});
test('barrier fingerprint, project/model/load identity and invalid index cannot reach SDK extraction', async () => {
  const f = fixture(); await f.loaded(); const input = barrierRequest();
  f.send('START_BARRIER_CAPTURE', { ...input, scope: { ...input.scope, contentFingerprint: 'e'.repeat(64) } }); await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'MODEL_SELECTION_CHANGED');
  const prior = f.bridge.getState().requests;
  f.send('START_BARRIER_CAPTURE', { ...input, scope: { ...input.scope, projectId: uuid(999) } });
  f.send('START_BARRIER_CAPTURE', { ...input, scope: { ...input.scope, modelVersionId: uuid(999) } });
  f.send('START_BARRIER_CAPTURE', input, { loadId: uuid(999) });
  f.send('READ_BARRIER_CAPTURE', { captureId: input.captureId, index: 3000 }); await turn();
  assert.equal(f.bridge.getState().requests, prior); assert.equal(f.facts.barrierStarts, 0); assert.equal(f.facts.barrierReads, 0); f.bridge.dispose();
});
test('barrier and tray capture response kinds cannot consume one another', async () => {
  for (const kind of ['barrier', 'model']) {
    const f = fixture(); await f.loaded(); const input = barrierRequest();
    if (kind === 'barrier') { f.send('START_BARRIER_CAPTURE', input); await turn(); f.send('READ_MODEL_CAPTURE', { captureId: input.captureId, index: 1 }); }
    else { f.send('START_MODEL_CAPTURE', { captureId: input.captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn(); f.send('READ_BARRIER_CAPTURE', { captureId: input.captureId, index: 1 }); }
    await turn(); assert.equal(f.messages('ERROR').at(-1).payload.code, 'EXTRACTION_FAILED'); assert.equal(f.facts.barrierReads, 0); f.bridge.dispose();
  }
});
test('barrier capture replay is ignored and foreign capture UUID cannot consume its active scope', async () => {
  const f = fixture(); await f.loaded(); const input = barrierRequest(), start = f.send('START_BARRIER_CAPTURE', input); await turn();
  f.send(start.type, start.payload, start); await turn(); assert.equal(f.facts.barrierStarts, 1);
  f.send('READ_BARRIER_CAPTURE', { captureId: uuid(999), index: 1 }); await turn();
  assert.equal(f.facts.barrierReads, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'EXTRACTION_FAILED'); f.bridge.dispose();
});
test('cancelling barrier extraction suppresses a late SDK geometry reply', async () => {
  const pending = deferred(); let capturedSignal;
  const f = fixture({ startBarrierCapture: (_input, signal) => { capturedSignal = signal; return pending.promise; } });
  await f.loaded(); const input = barrierRequest(), command = f.send('START_BARRIER_CAPTURE', input); await turn();
  f.send('CANCEL_REQUEST', { targetRequestId: command.requestId }); assert.equal(capturedSignal.aborted, true);
  pending.resolve({ captureId: input.captureId, index: 0, done: false, eventJson: '{}' }); await turn();
  assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'cancelled'); f.bridge.dispose();
});
test('producer sessions categorically exclude all new barrier extraction commands', async () => {
  const f = fixture({ resourceMode: 'producer' }); await f.loaded(); const before = f.bridge.getState().requests;
  f.send('START_BARRIER_CAPTURE', barrierRequest()); f.send('READ_BARRIER_CAPTURE', { captureId: barrierRequest().captureId, index: 0 }); await turn();
  assert.equal(f.bridge.getState().requests, before); assert.equal(f.facts.barrierStarts, 0); assert.equal(f.facts.barrierReads, 0); f.bridge.dispose();
});
test('barrier extraction reserves its full response allowance and refuses a saturated starting lane', async () => {
  const f = fixture(); await f.loaded(); for (let i = f.bridge.getState().requests; i < 1091; i++) f.send('CLEAR_ROUTE', { reason: 'user' });
  f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn(); assert.equal(f.facts.barrierStarts, 0);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'CAPTURE_RELOAD_REQUIRED'); f.bridge.dispose();
});
test('barrier extraction shares the unchanged two-operation capability ceiling', async () => {
  const permission = deferred(), f = fixture({ fetchImpl: async url => {
    if (url.endsWith('/pathfinder-authorization')) { await permission.promise; return Response.json({ authorized: true, loadId: uuid(4) }); }
    return descriptorResponse();
  } });
  await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); f.send('READ_MODEL_OBJECTS', { cursor: 0, limit: 1, query: '' });
  const rejected = f.send('READ_SELECTION', {}); await turn();
  assert.equal(f.messages('ERROR').find(value => value.requestId === rejected.requestId).payload.code, 'INVALID_STATE'); assert.equal(f.facts.barrierStarts, 0);
  permission.resolve(); await turn(); assert.equal(f.facts.barrierStarts, 1); f.bridge.dispose();
});
test('barrier adapter replies must echo the exact requested capture UUID and part index before emission', async () => {
  for (const mismatch of ['captureId', 'index']) {
    const f = fixture({ startBarrierCapture: async ({ captureId }) => ({ captureId: mismatch === 'captureId' ? uuid(999) : captureId,
      index: mismatch === 'index' ? 1 : 0, done: false, eventJson: '{"privateGeometry":"wrong-scope"}' }) });
    await f.loaded(); f.send('START_BARRIER_CAPTURE', barrierRequest()); await turn();
    assert.equal(f.messages('BARRIER_CAPTURE_EVENT').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'EXTRACTION_FAILED');
    assert.equal(JSON.stringify(f.sent).includes('privateGeometry'), false); f.bridge.dispose();
  }
});

test('Hide and assignment capture preserve the camera through both cleanup commands', async () => {
  const clears = [], f = fixture({ clearRoute: options => clears.push(options) });
  await f.loaded(); f.send('SHOW_TRAY', { sdkObjectIds: [23] }); await turn();
  const hide = f.send('CLEAR_ROUTE', { reason: 'user', preserveCamera: true }); await turn();
  assert.deepEqual(clears.at(-1), { preserveCamera: true });
  assert.equal(f.messages('ROUTE_CLEARED').at(-1).requestId, hide.requestId);
  const captureId = uuid(19);
  f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
  assert.deepEqual(clears.at(-1), { preserveCamera: true });
  assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 1);
  f.send('CLEAR_ROUTE', { reason: 'user' }); await turn();
  assert.deepEqual(clears.at(-1), { preserveCamera: false }); f.bridge.dispose();
});

test('capture timing emits one bounded aggregate without identities or model values', async () => {
  const f = fixture(), observations = [];
  f.window.console = { debug: (...value) => observations.push(value) };
  await f.loaded(); const captureId = uuid(19);
  f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['PRIVATE-TRAY'], allowedCategories: ['LV'], equipmentNames: ['PRIVATE-EQUIPMENT'] }); await turn();
  assert.equal(observations.length, 0);
  f.send('READ_MODEL_CAPTURE', { captureId, index: 1 }); await turn();
  assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 2); assert.equal(observations.length, 1);
  const [label, timing] = observations[0]; assert.equal(label, 'WFC capture frame timing'); assert.equal(timing.outcome, 'completed');
  assert.equal(timing.commandCount, 2); assert.equal(timing.authorizationCalls, 4); assert.equal(timing.adapterCalls, 2);
  for (const [key, value] of Object.entries(timing)) if (typeof value === 'number') assert.ok(Number.isFinite(value) && value >= 0 && value <= 3_600_000, key);
  const encoded = JSON.stringify(observations); for (const forbidden of [captureId, uuid(1), uuid(2), 'PRIVATE-TRAY', 'PRIVATE-EQUIPMENT', 'contentFingerprint', 'cookieSecret']) assert.equal(encoded.includes(forbidden), false);
  f.bridge.dispose(); assert.equal(observations.length, 1);
});
test('capture timing logging cannot change success or stopped cleanup', async () => {
  for (const stop of [false, true]) {
    const f = fixture(); let calls = 0; f.window.console = { debug: () => { calls++; throw Error('Broken diagnostic sink'); } };
    await f.loaded(); const captureId = uuid(18);
    f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
    if (stop) f.bridge.dispose(); else { f.send('READ_MODEL_CAPTURE', { captureId, index: 1 }); await turn(); }
    assert.equal(calls, 1); assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, stop ? 1 : 2); f.bridge.dispose(); assert.equal(calls, 1);
  }
});

test('preparation exact discovery is current-admin authorized before and after SDK work, cancellation suppresses a late page',async()=>{
 const request={schemaVersion:'wfc.pf.viewer-discovery.v1',mode:'names',names:['TRAY-001'],rootObjectId:null,cursor:0,limit:128,visibilityScope:{...preparationVisibilityScope}};
 for(const cancel of [false,true]){
  const waiting=deferred(),f=fixture({readPreparationObjects:()=>waiting.promise});await f.loaded();const command=f.send('READ_PREPARATION_OBJECTS',request);await turn();
  if(cancel)f.send('CANCEL_REQUEST',{targetRequestId:command.requestId});
  waiting.resolve({schemaVersion:request.schemaVersion,mode:'names',names:request.names,rootObjectId:null,cursor:0,matchingPolicyVersion:'wfc.pf.project-exact-candidates.v3',visibilityScope:{...preparationVisibilityScope},indexedObjectCount:1,propertyScan:null,objects:[],nextCursor:null,complete:true});await turn();
  assert.equal(f.messages('PREPARATION_OBJECTS').length,cancel?0:1);if(!cancel){assert.equal(f.messages('PREPARATION_OBJECTS')[0].payload.matchingPolicyVersion,'wfc.pf.project-exact-candidates.v3');assert.deepEqual(f.messages('PREPARATION_OBJECTS')[0].payload.visibilityScope,request.visibilityScope);}const auth=f.fetches.filter(value=>value.url.endsWith('/pathfinder-authorization'));assert.equal(auth.length,2);if(cancel)assert.equal(auth.at(-1).init.signal.aborted,true);f.bridge.dispose();
 }
});

test('preparation progress keeps the exact live command identity and stops after cancellation or completion', async () => {
  const request = { schemaVersion: 'wfc.pf.viewer-discovery.v1', mode: 'equipment', names: ['EQ'], rootObjectId: null, cursor: 0, limit: 128 };
  for (const cancelled of [false, true]) {
    const waiting = deferred(); let report;
    const f = fixture({ readPreparationObjects: async (_request, _signal, progress) => {
      report = progress; progress({ phase: 'properties', loaded: 0, total: 1000 }); return waiting.promise;
    } });
    await f.loaded(); const command = f.send('READ_PREPARATION_OBJECTS', request); await turn();
    assert.equal(f.messages('PREPARATION_PROGRESS').length, 1);
    const first = f.messages('PREPARATION_PROGRESS')[0];
    for (const key of ['requestId', 'instanceId', 'projectId', 'modelVersionId', 'loadId']) assert.equal(first[key], command[key]);
    assert.equal(f.messages('PREPARATION_OBJECTS').length, 0);
    report({ phase: 'properties', loaded: 512, total: 1000 });
    assert.equal(f.messages('PREPARATION_PROGRESS').length, 2);
    if (cancelled) f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    waiting.resolve({ schemaVersion: request.schemaVersion, mode: request.mode, names: request.names, rootObjectId: null, cursor: 0,
      matchingPolicyVersion: 'wfc.pf.project-exact-candidates.v3', visibilityScope: { ...preparationVisibilityScope }, indexedObjectCount: 1000,
      propertyScan: { attemptedObjectCount: 1000, returnedObjectCount: 999, omittedObjectCount: 1, complete: false }, objects: [], nextCursor: null, complete: true });
    await turn(); report({ phase: 'properties', loaded: 1000, total: 1000 });
    assert.equal(f.messages('PREPARATION_PROGRESS').length, 2);
    assert.equal(f.messages('PREPARATION_OBJECTS').length, cancelled ? 0 : 1);
    if (!cancelled) assert.equal(f.messages('PREPARATION_OBJECTS')[0].payload.propertyScan.complete, false);
    f.bridge.dispose();
  }
});

test('equipment discovery preserves bounded failure codes without SDK details and permits a later authorized retry',async()=>{
 for(const code of ['PREPARATION_VISIBILITY_UNAVAILABLE','PREPARATION_VISIBILITY_CHANGED',
  'PREPARATION_EQUIPMENT_PROPERTIES_TIMEOUT','PREPARATION_EQUIPMENT_PROPERTIES_FAILED','PREPARATION_DISCOVERY_DEADLINE',
  'PREPARATION_EQUIPMENT_SCAN_LIMIT','PREPARATION_EQUIPMENT_ROW_LIMIT','PREPARATION_EQUIPMENT_INDEX_LIMIT','PREPARATION_EQUIPMENT_PROPERTIES_INVALID','PREPARATION_DISCOVERY_RESULT_INVALID']){
  let fail=true;const f=fixture({readPreparationObjects:async request=>{if(fail)throw Object.assign(new Error('Private SDK details'),{code});
   return {schemaVersion:request.schemaVersion,mode:request.mode,names:request.names,rootObjectId:null,cursor:0,matchingPolicyVersion:'wfc.pf.project-exact-candidates.v3',visibilityScope:{...preparationVisibilityScope},
    indexedObjectCount:1,propertyScan:{attemptedObjectCount:1,returnedObjectCount:1,omittedObjectCount:0,complete:true},objects:[],nextCursor:null,complete:true};}});
  await f.loaded();const request={schemaVersion:'wfc.pf.viewer-discovery.v1',mode:'equipment',names:['EQ'],indexNames:['EQ','OTHER'],rootObjectId:null,cursor:0,limit:128};
  f.send('READ_PREPARATION_OBJECTS',request);await turn();const error=f.messages('ERROR').at(-1).payload;
  assert.equal(error.code,code);assert.equal(error.operation,'READ_PREPARATION_OBJECTS');assert.ok(!error.message.includes('Private SDK details'));assert.equal(f.facts.finishes,0);
  assert.equal(error.retryable,true);assert.equal(f.states.at(-1).phase,'loaded');assert.equal(f.loads[0].signal.aborted,false);
  fail=false;f.send('READ_PREPARATION_OBJECTS',request);await turn();assert.equal(f.messages('PREPARATION_OBJECTS').length,1);
  assert.deepEqual(f.messages('PREPARATION_OBJECTS')[0].payload.names,['EQ']);assert.ok(!Object.hasOwn(f.messages('PREPARATION_OBJECTS')[0].payload,'indexNames'));f.bridge.dispose();
 }
});

test('a genuine SDK resource failure after loading still aborts the model instead of becoming a discovery refusal',async()=>{
 const f=fixture();await f.loaded();
 f.loads[0].onRuntimeError(Object.assign(new Error('Private failed resource URL'),{code:'RESOURCE_FAILED'}));await turn();
 assert.equal(f.messages('ERROR').at(-1).payload.code,'RESOURCE_FAILED');assert.equal(f.messages('ERROR').at(-1).payload.operation,'LOAD_MODEL');
 assert.equal(f.states.at(-1).phase,'error');assert.equal(f.loads[0].signal.aborted,true);assert.equal(f.facts.finishes,1);
 assert.ok(!JSON.stringify(f.sent).includes('Private failed resource URL'));f.bridge.dispose();
});

test('independent lookup empty-visible scope sends only an allowlisted actionable message', async () => {
  const f = fixture({ startModelCapture: async () => { throw Object.assign(new Error('SDK private object details must never escape'), { code: 'LOOKUP_GEOMETRY_NOT_FOUND' }); } });
  await f.loaded(); f.send('START_MODEL_CAPTURE', { captureId: uuid(17), lookupRouteCodes: ['/BC001'], equipmentNames: [] }); await turn();
  const error = f.messages('ERROR').at(-1).payload;
  assert.equal(error.code, 'LOOKUP_GEOMETRY_NOT_FOUND'); assert.equal(error.retryable, false);
  assert.equal(error.message, 'No display-visible route geometry matches the lookup. Check the route names and model visibility.');
  assert.equal(JSON.stringify(f.sent).includes('private object'), false); f.bridge.dispose();
});

test('HELLO uses exact target origin, forged origin/source/identity/direction/replays have no side effects', async () => {
  const f = fixture();
  assert.equal(f.window.crypto.randomUUID, undefined);
  assert.equal(f.messages('HELLO').length, 1); assert.equal(f.sent[0].origin, f.window.location.origin);
  assert.match(f.messages('HELLO')[0].requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  f.send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' }, {}, { origin: 'https://foreign.invalid' });
  f.send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' }, {}, { source: {} });
  f.send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' }, { instanceId: uuid(99) });
  f.send('HELLO', { supportedProtocolVersions: [1], sdkVersion: '7.130.0' });
  assert.equal(f.bridge.getState().phase, 'hello');
  const command = f.send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' }); await turn();
  f.send(command.type, command.payload, command); await turn();
  assert.equal(f.messages('RUNTIME_READY').length, 1); f.bridge.dispose();
});

test('computed path transports a complete8704-object foreground above the ordinary envelope ceiling',async()=>{
  const f=fixture();await f.loaded();const pathId=uuid(9801),objectIds=Array.from({length:MAX_PATH_OBJECT_IDS},(_,at)=>2147483647-at);
  f.send('BEGIN_COMPUTED_PATH',{pathId,pointCount:1,objectIds});await turn();
  f.send('APPEND_COMPUTED_PATH',{pathId,offset:0,points:[[1,2,3]]});await turn();
  f.send('COMMIT_COMPUTED_PATH',{pathId});await turn();
  assert.deepEqual(f.facts.computedPath,{objectIds,points:[[1,2,3]]});
  assert.equal(f.messages('COMPUTED_PATH_UPDATED').at(-1).payload.phase,'displayed');
  assert.equal(f.messages('ERROR').length,0);f.bridge.dispose();
});

test('computed path requires ordered complete bounded chunks and current cookie-bound admin permission', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(17);
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 3, objectIds: [23] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[10, 20, 30], [11, 22, 33]] }); await turn();
  assert.equal(f.facts.computedPath, undefined);
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 2, points: [[14, 25, 36]] }); await turn();
  const commit = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  assert.deepEqual(f.facts.computedPath, { objectIds: [23], points: [[10, 20, 30], [11, 22, 33], [14, 25, 36]] });
  f.send('ZOOM_ROUTE', { routeRequestId: commit.requestId }); assert.equal(f.facts.fits, 1);
  assert.equal(f.messages('COMPUTED_PATH_UPDATED').at(-1).payload.phase, 'displayed');
  const authorizations = f.fetches.filter(item => item.url.endsWith('/pathfinder-authorization'));
  assert.equal(authorizations.length, 4);
  assert.ok(authorizations.every(item => item.init.credentials === 'same-origin' && item.init.redirect === 'error' && item.init.headers === undefined));
  f.bridge.dispose();
});

test('computed path retains CAD route names through staged display alongside native IDs', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(17), routeNames = ['/BC901', '/BC027-1'];
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [23], routeNames }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn();
  f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  assert.deepEqual(f.facts.computedPath, { points: [[1, 2, 3]], objectIds: [23], routeNames });
  assert.equal(f.messages('COMPUTED_PATH_UPDATED').at(-1).payload.phase, 'displayed'); f.bridge.dispose();
});

test('bundle geometry reads are model-scoped and virtual segment pairs stay separate at commit', async () => {
  const geometry = { lines: [[[0,0,0],[1,0,0]]], objectIds: [4], complete: true };
  const f = fixture({ readRouteGeometry: async (route, options) => {
    assert.equal(route, '/A105'); assert.equal(options.routingBindings.modelVersionId, uuid(3)); return geometry;
  } });
  await f.loaded();
  f.send('READ_ROUTE_GEOMETRY', { rawRouting: '/A105', source: 'cable', cableId: uuid(24) });
  await turn();
  assert.deepEqual(f.messages('ROUTE_GEOMETRY').at(-1)?.payload, geometry);
  assert.equal(f.facts.shows.length, 0);
  const pathId = uuid(25), points = [[0,0,0],[1,0,0],[4,2,0],[5,2,0]];
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 4, segmentPairs: true, objectIds: [4], routeNames: ['A105'] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points }); await turn();
  f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  assert.deepEqual(f.facts.computedPath, { segmentPairs: true, points, objectIds: [4], routeNames: ['A105'] });
  f.facts.pickBundleSegment(1);
  assert.deepEqual(f.messages('BUNDLE_SEGMENT_PICKED').at(-1)?.payload, { index: 1 });
  f.bridge.dispose();
});

test('a successful zero-length engine result transports its one exact point without adding a second', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(17), points = [[1, 0, 0.5]];
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points }); await turn();
  f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  assert.deepEqual(f.facts.computedPath, { points, objectIds: [] }); assert.deepEqual(f.messages('COMPUTED_PATH_UPDATED').map(value => value.payload.received), [0, 1, 1]); f.bridge.dispose();
});

test('out-of-order/incomplete computed paths fail closed; Clear cancels a pending authorization', async () => {
  const f = fixture(); await f.loaded(); const pathId = uuid(17);
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 3, objectIds: [23] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 1, points: [[1, 2, 3]] }); await turn();
  f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn();
  assert.equal(f.facts.computedPath, undefined); assert.equal(f.messages('ERROR').at(-1).payload.code, 'PATH_INVALID');
  assert.deepEqual(f.states.at(-1), { phase: 'error', code: 'PATH_INVALID', operation: 'COMMIT_COMPUTED_PATH' });
  assert.equal(f.bridge.getState().phase, 'loaded'); f.bridge.dispose();
  const permission = deferred();
  const g = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? permission.promise : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  await g.loaded(); g.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 2, objectIds: [] });
  g.send('CLEAR_ROUTE', { reason: 'user' }); permission.resolve(Response.json({ authorized: true, loadId: uuid(4) })); await turn();
  assert.equal(g.messages('COMPUTED_PATH_UPDATED').length, 0); g.bridge.dispose();
});

test('picking and metadata reauthorize after SDK work; cancellation and revoked admin suppress results', async () => {
  const point = deferred(); let authorizationCount = 0;
  const f = fixture({ pickPoint: () => point.promise, fetchImpl: async url => {
    if (url.endsWith('/pathfinder-authorization')) return ++authorizationCount === 1 ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 });
    return Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 });
  } });
  await f.loaded(); f.send('PICK_POINT', {}); await turn(); point.resolve({ objectId: 23, point: [1, 2, 3], derivation: 'picked-surface-point' }); await turn();
  assert.equal(f.messages('POINT_PICKED').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
  const metadata = deferred(), g = fixture({ readModelObjects: () => metadata.promise }); await g.loaded();
  const request = g.send('READ_MODEL_OBJECTS', { cursor: 0, limit: 16, query: 'CAB' }); await turn();
  g.send('CANCEL_REQUEST', { targetRequestId: request.requestId });
  metadata.resolve({ cursor: 0, nextCursor: null, complete: true, query: 'CAB', coordinateFrame: 'world-metres-z-up', metresPerDisplayUnit: 1, globalOffsetMetres: [0, 0, 0], objects: [] }); await turn();
  assert.equal(g.messages('MODEL_OBJECTS').length, 0); g.bridge.dispose();
});

test('selection is cookie-bound admin authorized before and after SDK work, and Clear suppresses late selection', async () => {
  const selected = deferred(); let checks = 0;
  const f = fixture({ readSelection: () => selected.promise, fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? ++checks === 1 ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 }) : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  await f.loaded(); f.send('READ_SELECTION', {}); await turn(); selected.resolve({ coordinateFrame: 'world-metres-z-up', metresPerDisplayUnit: 1, globalOffsetMetres: [0, 0, 0], objects: [] }); await turn();
  assert.equal(f.messages('MODEL_SELECTION').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
  const late = deferred(), g = fixture({ readSelection: () => late.promise }); await g.loaded(); g.send('READ_SELECTION', {}); await turn(); g.send('CLEAR_ROUTE', { reason: 'user' });
  late.resolve({ coordinateFrame: 'world-metres-z-up', metresPerDisplayUnit: 1, globalOffsetMetres: [0, 0, 0], objects: [] }); await turn(); assert.equal(g.messages('MODEL_SELECTION').length, 0); g.bridge.dispose();
});

test('transparency is bounded to the current committed path and delayed authorization cannot change a replacement', async () => {
  const f = fixture(); await f.loaded();
  const display = async pathId => { f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [] }); await turn(); f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn(); const committed = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn(); return committed; };
  const first = await display(uuid(90)); f.send('SET_PATH_TRANSPARENCY', { routeRequestId: first.requestId, percent: 40 }); await turn(); assert.equal(f.facts.transparency, 40);
  const second = await display(uuid(91)); f.send('SET_PATH_TRANSPARENCY', { routeRequestId: first.requestId, percent: 90 }); await turn(); assert.equal(f.facts.transparency, 40); assert.equal(f.messages('ERROR').at(-1).payload.code, 'NO_DRAWABLE_ROUTE');
  f.send('SET_PATH_TRANSPARENCY', { routeRequestId: second.requestId, percent: 100 }); f.send('CLEAR_ROUTE', { reason: 'user' }); await turn(); assert.equal(f.facts.transparency, 40); assert.equal(f.messages('PATH_TRANSPARENCY_UPDATED').length, 1); f.bridge.dispose();
});

async function displayComputedForTransparency(f, pathId) {
  f.send('BEGIN_COMPUTED_PATH', { pathId, pointCount: 1, objectIds: [] }); await turn();
  f.send('APPEND_COMPUTED_PATH', { pathId, offset: 0, points: [[1, 2, 3]] }); await turn();
  const committed = f.send('COMMIT_COMPUTED_PATH', { pathId }); await turn(); return committed;
}

test('transparency reauthorizes after material preflight and makes no change after role revocation', async () => {
  const prepared = deferred(); let authorized = true;
  const f = fixture({
    setPathTransparency: async (percent, _signal, beforeCommit) => { await prepared.promise; await beforeCommit(); f.facts.transparency = percent; },
    fetchImpl: async url => url.endsWith('/pathfinder-authorization')
      ? authorized ? Response.json({ authorized: true, loadId: uuid(4) }) : new Response(null, { status: 403 })
      : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }),
  });
  await f.loaded(); const shown = await displayComputedForTransparency(f, uuid(110));
  f.send('SET_PATH_TRANSPARENCY', { routeRequestId: shown.requestId, percent: 75 }); await turn();
  authorized = false; prepared.resolve(); await turn();
  assert.equal(f.facts.transparency, undefined); assert.equal(f.messages('PATH_TRANSPARENCY_UPDATED').length, 0);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});

test('Clear, cancellation, replacement and disposal cannot publish late preflighted transparency', async () => {
  for (const action of ['clear', 'cancel', 'replace', 'dispose']) {
    const prepared = deferred();
    const f = fixture({ setPathTransparency: async (percent, _signal, beforeCommit) => { await prepared.promise; await beforeCommit(); f.facts.transparency = percent; } });
    await f.loaded(); const shown = await displayComputedForTransparency(f, uuid(111));
    const pending = f.send('SET_PATH_TRANSPARENCY', { routeRequestId: shown.requestId, percent: 75 }); await turn();
    if (action === 'clear') f.send('CLEAR_ROUTE', { reason: 'user' });
    if (action === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: pending.requestId });
    if (action === 'replace') await displayComputedForTransparency(f, uuid(112));
    if (action === 'dispose') f.send('DISPOSE', { reason: 'unmount' });
    prepared.resolve(); await turn();
    assert.equal(f.facts.transparency, undefined, action); assert.equal(f.messages('PATH_TRANSPARENCY_UPDATED').length, 0, action); f.bridge.dispose();
  }
});

test('late final transparency authorization cannot mutate a cleared path', async () => {
  const permission = deferred(); let reads = 0;
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization')
    ? ++reads === 5 ? permission.promise : Response.json({ authorized: true, loadId: uuid(4) })
    : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  await f.loaded(); const shown = await displayComputedForTransparency(f, uuid(113));
  f.send('SET_PATH_TRANSPARENCY', { routeRequestId: shown.requestId, percent: 75 }); await turn(); assert.equal(reads, 5);
  f.send('CLEAR_ROUTE', { reason: 'user' }); permission.resolve(Response.json({ authorized: true, loadId: uuid(4) })); await turn();
  assert.equal(f.facts.transparency, undefined); assert.equal(f.messages('PATH_TRANSPARENCY_UPDATED').length, 0); f.bridge.dispose();
});

test('partial appearance restoration errors are sanitized and leave Clear available for retry', async () => {
  for (const type of ['CLEAR_ROUTE', 'SHOW_ROUTE', 'START_MODEL_CAPTURE', 'BEGIN_COMPUTED_PATH']) {
    let broken = false;
    const f = fixture({ clearRoute: () => { if (broken) throw Object.assign(new Error('private://material-token'), { code: 'APPEARANCE_RESTORE_FAILED' }); } });
    await f.loaded(); await displayComputedForTransparency(f, uuid(114)); broken = true;
    const payload = type === 'CLEAR_ROUTE' ? { reason: 'user' } : type === 'SHOW_ROUTE' ? { rawRouting: 'BC1', source: 'manual', cableId: null }
      : type === 'BEGIN_COMPUTED_PATH' ? { pathId: uuid(115), pointCount: 1, objectIds: [] }
        : { captureId: uuid(116), routeCodes: ['BC1'], allowedCategories: ['Control'], equipmentNames: [] };
    f.send(type, payload); await turn();
    const result = f.messages('ERROR').at(-1); assert.equal(result.payload.code, 'APPEARANCE_RESTORE_FAILED', type);
    assert.equal(result.payload.retryable, true); assert.match(result.payload.message, /Press Clear again/);
    assert.equal(JSON.stringify(f.sent).includes('material-token'), false); assert.equal(f.messages('ROUTE_CLEARED').length, 0);
    broken = false; f.send('CLEAR_ROUTE', { reason: 'user' }); await turn();
    assert.equal(f.messages('ROUTE_CLEARED').length, 1, type); f.bridge.dispose();
  }
});

test('model capture transport is request-bound, reauthorizes each part and reserves the replay budget', async () => {
  const f = fixture(); await f.loaded(); const captureId = uuid(17);
  const start = f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['Control'], equipmentNames: ['EQ-001'] }); await turn();
  f.send('READ_MODEL_CAPTURE', { captureId, index: 1 }); await turn();
  assert.deepEqual(f.messages('MODEL_CAPTURE_EVENT').map(value => [value.payload.index, value.payload.done]), [[0, false], [1, true]]);
  assert.equal(f.messages('MODEL_CAPTURE_EVENT')[0].requestId, start.requestId);
  assert.equal(f.fetches.filter(value => value.url.endsWith('/pathfinder-authorization')).length, 4); f.bridge.dispose();
  const g = fixture(); await g.loaded();
  for (let i = 0; i < 1090; i++) g.send('CANCEL_REQUEST', { targetRequestId: uuid(8000 + i) });
  g.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
  assert.equal(g.messages('MODEL_CAPTURE_EVENT').length, 0); assert.equal(g.messages('ERROR').at(-1).payload.code, 'CAPTURE_RELOAD_REQUIRED'); g.bridge.dispose();
});
test('the overall capture deadline starts before initial authorization and refuses a delayed start', async t => {
  let now = 1000000, started = 0; t.mock.method(Date, 'now', () => now); const permission = deferred();
  const f = fixture({ startModelCapture: async ({ captureId }) => { started++; return { captureId, index: 0, done: false, eventJson: '{}' }; }, fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? permission.promise : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  t.after(() => f.bridge.dispose()); await f.loaded(); f.send('START_MODEL_CAPTURE', { captureId: uuid(119), routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
  now += 300001; permission.resolve(Response.json({ authorized: true, loadId: uuid(4) })); await turn();
  assert.equal(started, 0); assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'EXTRACTION_FAILED');
});
test('a final capture response cannot publish after delayed postauthorization exceeds the shared deadline', async t => {
  let now = 2000000, authorizations = 0; t.mock.method(Date, 'now', () => now); const permission = deferred();
  const f = fixture({ fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? ++authorizations === 4 ? permission.promise : Response.json({ authorized: true, loadId: uuid(4) }) : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  t.after(() => f.bridge.dispose()); await f.loaded(); const captureId = uuid(120);
  f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
  f.send('READ_MODEL_CAPTURE', { captureId, index: 1 }); await turn(); assert.equal(authorizations, 4);
  now += 300001; permission.resolve(Response.json({ authorized: true, loadId: uuid(4) })); await turn();
  assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 1); assert.equal(f.messages('ERROR').at(-1).payload.code, 'EXTRACTION_FAILED');
});
test('staged input ACKs and first output stay separately typed and reauthorize every round', async () => {
  let p;
  const f = fixture({ startModelCapture: async ({ captureId }) => ({ captureId, phase: 'receiving', receivedNameCount: 0, scopeSha256: null, equipmentNamesSha256: null }), readModelCapture: async value => Object.hasOwn(value, 'equipmentOffset') ? ({ captureId: value.captureId, phase: 'ready', receivedNameCount: 1, scopeSha256: p.descriptor.scopeSha256, equipmentNamesSha256: p.descriptor.equipmentNamesSha256 }) : ({ captureId: value.captureId, index: 0, done: false, eventJson: '{}' }) });
  await f.loaded();
  p = await planModelCaptureInput({ routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: ['EQ-1'] }, { captureId: uuid(117), envelopeIdentity: { instanceId: uuid(1), projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4) } });
  f.send('START_MODEL_CAPTURE', p.startPayload); await turn(); f.send('READ_MODEL_CAPTURE', p.chunks[0]); await turn(); f.send('READ_MODEL_CAPTURE', { captureId: uuid(117), index: 0 }); await turn();
  assert.equal(f.messages('MODEL_CAPTURE_INPUT_ACK').length, 2); assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 1); assert.equal(f.fetches.filter(r => r.url.endsWith('/pathfinder-authorization')).length, 6); f.bridge.dispose();
});
test('Clear or revoked authority after a staged append cannot publish a late input ACK', async () => {
  for (const revoke of [false, true]) {
    const gate = deferred(); let blocked = false;
    const p = await planModelCaptureInput({ routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: ['EQ-1'] }, { captureId: uuid(118), envelopeIdentity: { instanceId: uuid(1), projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4) } });
    const f = fixture({ startModelCapture: async ({ captureId }) => ({ captureId, phase: 'receiving', receivedNameCount: 0, scopeSha256: null, equipmentNamesSha256: null }), readModelCapture: async ({ captureId }) => { await gate.promise; return { captureId, phase: 'ready', receivedNameCount: 1, scopeSha256: p.descriptor.scopeSha256, equipmentNamesSha256: p.descriptor.equipmentNamesSha256 }; }, fetchImpl: async url => url.endsWith('/pathfinder-authorization') ? blocked ? new Response('', { status: 403 }) : Response.json({ authorized: true, loadId: uuid(4) }) : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 342, totalBytes: 439007803 }) });
    await f.loaded(); f.send('START_MODEL_CAPTURE', p.startPayload); await turn(); assert.equal(f.messages('MODEL_CAPTURE_INPUT_ACK').length, 1);
    f.send('READ_MODEL_CAPTURE', p.chunks[0]); await turn(); if (revoke) blocked = true; else f.send('CLEAR_ROUTE', { reason: 'user' }); gate.resolve(); await turn(); assert.equal(f.messages('MODEL_CAPTURE_INPUT_ACK').length, 1); if (revoke) assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
  }
});

test('actual index promise gates MODEL_LOADED and descriptors use cookie-only fixed same-origin paths', async () => {
  const index = deferred(); const f = fixture({ prepareIndex: () => index.promise }); await f.init();
  const command = f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  assert.equal(f.messages('MODEL_LOADED').length, 0);
  assert.equal(f.fetches[0].url, `http://localhost:18085/api/projects/${uuid(2)}/model-versions/${uuid(3)}/viewer-sessions/${uuid(6)}/descriptor`);
  assert.equal(f.fetches[0].init.credentials, 'same-origin'); assert.equal(f.fetches[0].init.redirect, 'error'); assert.equal(f.fetches[0].init.headers, undefined);
  assert.equal(f.loads[0].modelUrl, `http://localhost:18085/api/projects/${uuid(2)}/model-versions/${uuid(3)}/viewer-sessions/${uuid(6)}/resources/output/0/0.svf`);
  index.resolve(); await turn();
  assert.deepEqual(f.messages('MODEL_LOADED')[0], { ...command, type: 'MODEL_LOADED', payload: { sdkVersion: '7.130.0', format: 'svf', nodeIndexReady: true } }); f.bridge.dispose();
});

test('cancelling INIT suppresses late readiness and permits a fresh controlled initialization', async () => {
  const pending = deferred(); let attempts = 0;
  const f = fixture({ initialize: async () => { if (++attempts === 1) await pending.promise; } });
  const init = f.send('INIT', { locale: 'bg', expectedSdkVersion: '7.130.0' });
  f.send('CANCEL_REQUEST', { targetRequestId: init.requestId });
  pending.resolve(); await turn(); assert.equal(f.messages('RUNTIME_READY').length, 0);
  assert.equal(f.messages('REQUEST_CANCELLED')[0].payload.outcome, 'cancelled');
  await f.init(); assert.equal(f.messages('RUNTIME_READY').length, 1); f.bridge.dispose();
});

test('new load aborts old load, rejects late progress/completion and cannot reuse old loadId', async () => {
  const old = deferred(); const f = fixture({ load: value => value.signal.aborted ? Promise.reject(new Error()) : f.loads.length === 1 ? old.promise : f.handle });
  await f.init(); const first = f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  const second = f.send('LOAD_MODEL', { sessionId: uuid(7) }, { loadId: uuid(8), modelVersionId: uuid(9) }); await turn();
  assert.equal(f.loads[0].signal.aborted, true);
  f.loads[0].onProgress({ phase: 'model', loaded: 99, total: 100 }); old.resolve(f.handle); await turn();
  assert.equal(f.messages('MODEL_LOADED').length, 1); assert.equal(f.messages('MODEL_LOADED')[0].requestId, second.requestId);
  assert.equal(f.messages('MODEL_PROGRESS').filter(message => message.requestId === first.requestId && message.payload.loaded === 99).length, 0);
  f.send('LOAD_MODEL', { sessionId: uuid(6) }, { loadId: first.loadId }); await turn(); assert.equal(f.loads.length, 2); f.bridge.dispose();
});

test('cancel pending load aborts transport and suppresses late model/index callbacks', async () => {
  const index = deferred(); const f = fixture({ prepareIndex: () => index.promise }); await f.init();
  const command = f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  f.send('CANCEL_REQUEST', { targetRequestId: command.requestId }); index.resolve(); await turn();
  assert.equal(f.loads[0].signal.aborted, true); assert.equal(f.messages('MODEL_LOADED').length, 0);
  assert.equal(f.messages('REQUEST_CANCELLED')[0].payload.outcome, 'cancelled'); f.bridge.dispose();
});

test('empty/marker-only/invalid routing clears previous overlays without invoking geometry', async () => {
  const f = fixture(); await f.loaded();
  const shown = f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
  f.send('ZOOM_ROUTE', { routeRequestId: shown.requestId }); assert.equal(f.facts.fits, 1);
  for (const rawRouting of ['', '/SECONDARY/', 'BC1／BC2']) { f.send('SHOW_ROUTE', { rawRouting, source: 'manual', cableId: null }); await turn(); }
  assert.deepEqual(f.facts.shows, ['BC1']); assert.ok(f.facts.clears >= 4);
  assert.equal(f.messages('ROUTE_RESULT').length, 3); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ROUTE_INVALID');
  f.send('ZOOM_ROUTE', { routeRequestId: shown.requestId }); assert.equal(f.messages('ERROR').at(-1).payload.code, 'NO_DRAWABLE_ROUTE'); f.bridge.dispose();
});

test('partial/missing/ambiguous/non-drawable matches remain occurrence-preserving model-only results', async () => {
  const f = fixture({ showRoute: async () => ({ segments: [{ status: 'found', count: 1, drawable: true }, { status: 'missing', count: 0, drawable: false }, { status: 'ambiguous', count: 2, drawable: false }, { status: 'found', count: 1, drawable: false }], lineCount: 2, diagnostics: { connectors: [{}] } }) });
  await f.loaded(); f.send('SHOW_ROUTE', { rawRouting: 'BC1/SECONDARY/X/Y/BC1', source: 'cable', cableId: uuid(12) }); await turn();
  const result = f.messages('ROUTE_RESULT')[0].payload;
  assert.deepEqual(result.segments.map(segment => segment.segmentIndex), [0, 2, 3, 4]);
  assert.deepEqual(result.segments.map(segment => segment.model.state), ['found', 'missing', 'ambiguous', 'found']);
  assert.equal(result.drawableCount, 1); assert.equal(result.lineCount, 2); assert.equal(Object.hasOwn(result, 'project'), false);
  assert.ok(result.warnings.some(warning => warning.code === 'UNMODELLED_CONNECTOR')); f.bridge.dispose();
});

test('saved route points and equipment reach the renderer while the result keeps its existing shape', async () => {
  let received;
  const f = fixture({ showRoute: async (raw, options) => {
    received = { endpoints: options.endpoints, endpointObjectIds: options.endpointObjectIds };
    return { segments: parseRouting(raw).segments.map(() => ({ status: 'found', count: 1, drawable: true })), lineCount: 1 };
  } });
  await f.loaded();
  const endpoints = { from: [15.166498219775821, 70.48999990102271, 13.079999998941831],
    to: [7.669998219775822, 69.52053115102271, 13.452350005045348] };
  const rawRouting = '/BC907/BC022/BC021/BC023/SECONDARY';
  const foreground = { endpoints, endpointObjectIds: [27, 53] };
  f.send('SHOW_ROUTE', { rawRouting, source: 'cable', cableId: uuid(12), ...foreground });
  await turn();
  assert.deepEqual(received, foreground);
  const result = f.messages('ROUTE_RESULT')[0].payload;
  assert.equal(result.rawRouting, rawRouting);
  assert.equal(result.lineCount, 1);
  assert.equal(Object.hasOwn(result, 'endpoints'), false);
  assert.equal(Object.hasOwn(result, 'endpointObjectIds'), false);
  f.bridge.dispose();
});

test('each route reads current cookie-bound published mappings without extending the parent command', async () => {
  let reads = 0;
  const f = fixture({ routingBindings: () => routingBindings({ aggregateId: uuid(7), bindings: [{ routeName: '/A105', rootObjectIds: [`dbid:${++reads + 1}`] }] }) });
  await f.loaded();
  for (let i = 0; i < 2; i++) { f.send('SHOW_ROUTE', { rawRouting: '/A105', source: 'cable', cableId: uuid(12) }); await turn(); }
  assert.deepEqual(f.facts.bindingShows.map(value => value.bindings[0].rootObjectIds), [['dbid:2'], ['dbid:3']]);
  const fetches = f.fetches.filter(value => new URL(value.url).pathname.endsWith('/routing-bindings'));
  assert.equal(fetches.length, 2);
  for (const { url, init } of fetches) {
    assert.equal(url, `http://localhost:18085/api/projects/${uuid(2)}/model-versions/${uuid(3)}/viewer-sessions/${uuid(6)}/routing-bindings?routeCodes=%5B%22A105%22%5D`);
    assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store'); assert.equal(init.mode, 'same-origin'); assert.equal(init.redirect, 'error'); assert.equal(init.headers, undefined);
  }
  const count = f.facts.shows.length;
  f.send('SHOW_ROUTE', { rawRouting: '/A105', source: 'manual', cableId: null, rootObjectIds: ['dbid:99'] }); await turn();
  assert.equal(f.facts.shows.length, count); assert.equal(f.fetches.filter(value => new URL(value.url).pathname.endsWith('/routing-bindings')).length, 2); f.bridge.dispose();
});

test('multi-root project mappings remain one logical match and produce an English provenance indication', async () => {
  const f = fixture({ routingBindings: routingBindings({ aggregateId: uuid(7), bindings: [{ routeName: '/A105', rootObjectIds: ['dbid:2', 'dbid:3'] }] }),
    showRoute: async (_raw, options) => {
      assert.deepEqual(options.routingBindings.bindings[0].rootObjectIds, ['dbid:2', 'dbid:3']);
      return { segments: [{ status: 'found', count: 1, drawable: true, mapped: true }], lineCount: 1 };
    } });
  await f.loaded(); f.send('SHOW_ROUTE', { rawRouting: '/A105', source: 'cable', cableId: uuid(12) }); await turn();
  const result = f.messages('ROUTE_RESULT')[0].payload;
  assert.deepEqual(result.segments[0].model, { state: 'found', matchCount: 1, drawable: true });
  assert.deepEqual(result.warnings, [{ code: 'PUBLISHED_TRAY_ROOT_MAPPING', segmentIndex: 0, message: 'This project tray is shown through its published model-root mapping.' }]);
  assert.equal(JSON.stringify(result).includes('dbid:'), false); f.bridge.dispose();
});

test('mapping requests scope exact normalized keys without splitting literal commas or caching other route replies', async () => {
  const f=fixture();await f.loaded();
  for(const rawRouting of ['/ＢＣ001/SECONDARY/A,B/BC001','/OTHER']){f.send('SHOW_ROUTE',{rawRouting,source:'manual',cableId:null});await turn();}
  const requests=f.fetches.filter(value=>new URL(value.url).pathname.endsWith('/routing-bindings'));
  assert.deepEqual(requests.map(value=>JSON.parse(new URL(value.url).searchParams.get('routeCodes'))),[['BC001','A,B'],['OTHER']]);
  assert.ok(requests.every(value=>value.init.credentials==='same-origin'&&value.init.cache==='no-store'));
  f.bridge.dispose();
});

test('route mapping limit and local geometry failures retain the loaded model and permit another Show', async () => {
  let reads=0,failGeometry=true;
  const f=fixture({routingBindings:()=>++reads===1?new Response('private oversized project',{status:413}):routingBindings(),
    showRoute:async()=>{if(failGeometry){failGeometry=false;throw new Error('Private SDK geometry details');}return {segments:[{status:'found',count:1,drawable:true}],lineCount:1};}});
  await f.loaded();
  f.send('SHOW_ROUTE',{rawRouting:'/BC001',source:'manual',cableId:null});await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code,'ROUTING_BINDINGS_LIMIT');
  f.send('SHOW_ROUTE',{rawRouting:'/BC001',source:'manual',cableId:null});await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code,'ROUTE_UNAVAILABLE');
  assert.equal(f.states.filter(state=>state.phase==='error').length,0);assert.equal(f.facts.finishes,0);
  f.send('SHOW_ROUTE',{rawRouting:'/BC001',source:'manual',cableId:null});await turn();
  assert.equal(f.messages('ROUTE_RESULT').length,1);assert.equal(JSON.stringify(f.sent).includes('Private SDK'),false);f.bridge.dispose();
});

test('unrequested project root mappings cannot enter a scoped display', async () => {
  const f=fixture({routingBindings:routingBindings({aggregateId:uuid(7),bindings:[{routeName:'/UNREQUESTED',rootObjectIds:['dbid:2']}]})});
  await f.loaded();f.send('SHOW_ROUTE',{rawRouting:'/BC001',source:'manual',cableId:null});await turn();
  assert.equal(f.facts.shows.length,0);assert.equal(f.messages('ERROR').at(-1).payload.code,'ROUTING_BINDINGS_INVALID');f.bridge.dispose();
});

test('oversized query keys and URI limits remain route-local without a global mapping fallback', async () => {
  const f=fixture();await f.loaded();f.send('SHOW_ROUTE',{rawRouting:'A'.repeat(501),source:'manual',cableId:null});await turn();
  assert.equal(f.fetches.filter(value=>new URL(value.url).pathname.endsWith('/routing-bindings')).length,0);
  assert.equal(f.messages('ERROR').at(-1).payload.code,'ROUTE_UNAVAILABLE');assert.equal(f.states.at(-1).phase,'loaded');f.bridge.dispose();
  const uri=fixture({routingBindings:new Response(null,{status:414})});await uri.loaded();uri.send('SHOW_ROUTE',{rawRouting:'/BC001',source:'manual',cableId:null});await turn();
  assert.equal(uri.messages('ERROR').at(-1).payload.code,'ROUTING_BINDINGS_LIMIT');assert.equal(uri.states.at(-1).phase,'loaded');uri.bridge.dispose();
});

test('mapping identity, revision, shape and response budgets are checked before geometry', async () => {
  for (const value of [routingBindings({ modelVersionId: uuid(99) }), routingBindings({ contentFingerprint: 'c'.repeat(64) }), routingBindings({ selectionRevision: 12 }),
    routingBindings({ extra: ['dbid:2'] }), new Response('x'.repeat(28 * 1024 + 1))]) {
    const f = fixture({ routingBindings: value }); await f.loaded(); f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
    assert.equal(f.facts.shows.length, 0); assert.equal(f.messages('ROUTE_RESULT').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ROUTING_BINDINGS_INVALID'); f.bridge.dispose();
  }
  let reads = 0;
  const f = fixture({ routingBindings: () => routingBindings({ selectionRevision: ++reads === 1 ? '12' : '13' }) });
  await f.loaded();
  for (let i = 0; i < 2; i++) { f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn(); }
  assert.equal(f.facts.shows.length, 1); assert.equal(f.messages('ERROR').at(-1).payload.code, 'ROUTING_BINDINGS_INVALID'); f.bridge.dispose();
});

test('a rejected published mapping preserves the loaded model and allows another Show', async () => {
  let reads = 0;
  const f = fixture({ routingBindings: () => ++reads === 1
    ? Response.json({ code: 'ROUTING_BINDINGS_INVALID', message: 'private mapping details' }, { status: 409 })
    : routingBindings() });
  await f.loaded();
  f.send('SHOW_ROUTE', { rawRouting: '/BC903/BC027-2/BC027-1/BC025/BC026/SECONDARY', source: 'cable', cableId: uuid(12) }); await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ROUTING_BINDINGS_INVALID');
  assert.equal(f.states.at(-1).phase, 'loaded');
  assert.equal(f.facts.finishes, 0); assert.equal(f.facts.shows.length, 0);
  assert.equal(JSON.stringify(f.sent).includes('private mapping details'), false);
  f.send('SHOW_ROUTE', { rawRouting: '/BC903', source: 'cable', cableId: uuid(12) }); await turn();
  assert.equal(f.messages('ROUTE_RESULT').length, 1); assert.equal(f.facts.shows.length, 1);
  assert.equal(f.facts.finishes, 0); f.bridge.dispose();
});

test('structured model mapping refusals retain their terminal identity', async () => {
  for (const code of ['MODEL_SELECTION_CHANGED', 'MODEL_UNAVAILABLE']) {
    const f = fixture({ routingBindings: () => Response.json({ code, message: 'private model details' }, { status: 409 }) });
    await f.loaded(); f.send('SHOW_ROUTE', { rawRouting: '/BC903', source: 'manual', cableId: null }); await turn();
    assert.equal(f.messages('ERROR').at(-1).payload.code, code);
    assert.equal(f.states.at(-1).phase, 'error'); assert.equal(f.facts.shows.length, 0);
    assert.equal(JSON.stringify(f.sent).includes('private model details'), false); f.bridge.dispose();
  }
});

test('protected mapping refusals preserve sanitized session and permission errors without falling back to names', async () => {
  for (const [status, code] of [[401, 'SESSION_EXPIRED'], [403, 'ACCESS_REVOKED'], [409, 'MODEL_SELECTION_CHANGED'], [410, 'SESSION_EXPIRED'], [503, 'MODEL_UNAVAILABLE']]) {
    const f = fixture({ routingBindings: () => new Response('private mapping details', { status }) }); await f.loaded();
    f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
    assert.equal(f.facts.shows.length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, code); assert.equal(JSON.stringify(f.sent).includes('private'), false); f.bridge.dispose();
  }
});

test('Clear, cancellation, replacement and disposal abort late mapping reads before SDK access', async () => {
  for (const action of ['clear', 'cancel', 'replace', 'dispose']) {
    const pending = deferred(), f = fixture({ routingBindings: () => pending.promise }); await f.loaded();
    const command = f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
    const read = f.fetches.find(value => new URL(value.url).pathname.endsWith('/routing-bindings'));
    if (action === 'clear') f.send('CLEAR_ROUTE', { reason: 'user' });
    if (action === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    if (action === 'replace') f.send('LOAD_MODEL', { sessionId: uuid(7) }, { modelVersionId: uuid(9), loadId: uuid(8) });
    if (action === 'dispose') f.bridge.dispose();
    assert.equal(read.init.signal.aborted, true);
    pending.resolve(routingBindings()); await turn(); assert.equal(f.facts.shows.length, 0); assert.equal(f.messages('ROUTE_RESULT').length, 0); f.bridge.dispose();
  }
});

test('a replacement load resets only its own mapping revision pin', async () => {
  let revision = '12'; const f = fixture({ routingBindings: () => routingBindings({ selectionRevision: revision }) });
  await f.loaded(); f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
  revision = '13'; f.send('LOAD_MODEL', { sessionId: uuid(7) }, { loadId: uuid(8) }); await turn();
  f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null }); await turn();
  assert.deepEqual(f.facts.bindingShows.map(value => value.selectionRevision), ['12', '13']); assert.equal(f.messages('ERROR').length, 0); f.bridge.dispose();
});

test('clear and cancel invalidate pending route results, stale identity and unknown target cannot change active view', async () => {
  const pending = deferred(); const f = fixture({ showRoute: () => pending.promise }); await f.loaded();
  const show = f.send('SHOW_ROUTE', { rawRouting: 'BC1', source: 'manual', cableId: null });
  f.send('CANCEL_REQUEST', { targetRequestId: show.requestId });
  f.send('CLEAR_ROUTE', { reason: 'user' });
  const before = f.facts.clears;
  f.send('CLEAR_ROUTE', { reason: 'user' }, { loadId: uuid(99) });
  assert.equal(f.facts.clears, before);
  f.send('CANCEL_REQUEST', { targetRequestId: uuid(100) });
  assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'unknown');
  pending.resolve({ segments: [{ status: 'found', count: 1, drawable: true }], lineCount: 1 }); await turn();
  assert.equal(f.messages('ROUTE_RESULT').length, 0); assert.equal(f.messages('ROUTE_CLEARED').length, 1); f.bridge.dispose();
});

for (const [status, code] of [[401, 'SESSION_EXPIRED'], [403, 'ACCESS_REVOKED'], [409, 'MODEL_SELECTION_CHANGED'], [410, 'SESSION_EXPIRED'], [503, 'MODEL_UNAVAILABLE']]) {
  test(`protected descriptor HTTP ${status} yields sanitized ${code} and no SDK model load`, async () => {
    const f = fixture({ fetchImpl: async () => new Response('private url and token', { status }) }); await f.loaded();
    assert.equal(f.loads.length, 0); assert.equal(f.messages('MODEL_LOADED').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, code);
    assert.equal(JSON.stringify(f.sent).includes('private'), false); f.bridge.dispose();
  });
}

test('descriptor oversized/wrong identity/external entrypoint never reaches SDK', async () => {
  for (const response of [() => new Response('x'.repeat(32769)), () => Response.json({ entrypoint: 'https://outside.invalid' })]) {
    const f = fixture({ fetchImpl: async () => response() }); await f.loaded();
    assert.equal(f.loads.length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'INVALID_MESSAGE'); f.bridge.dispose();
  }
});

test('409 MODEL_UNAVAILABLE safe code is preserved without disclosing backend text', async () => {
  const f = fixture({ fetchImpl: async () => Response.json({ code: 'MODEL_UNAVAILABLE', error: 'https://private.invalid/token' }, { status: 409 }) }); await f.loaded();
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'MODEL_UNAVAILABLE');
  assert.equal(JSON.stringify(f.sent).includes('private.invalid'), false); f.bridge.dispose();
});

test('worker failure rechecks protected descriptor to identify revoked session without renewal', async () => {
  let reads = 0; const f = fixture({ load: async () => { throw new Error('https://private.invalid/token'); }, fetchImpl: async () => {
    if (++reads > 1) return new Response('', { status: 410 });
    return Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 342, totalBytes: 439007803 });
  } }); await f.loaded();
  assert.equal(reads, 2); assert.equal(f.messages('ERROR').at(-1).payload.code, 'SESSION_EXPIRED');
  assert.equal(JSON.stringify(f.sent).includes('private.invalid'), false); f.bridge.dispose();
});

test('runtime error during indexing prevents late readiness and releases the failed model', async () => {
  const pending = deferred(); const f = fixture({ prepareIndex: () => pending.promise }); await f.init();
  f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  f.loads[0].onRuntimeError({ code: 'RESOURCE_FAILED' }); pending.resolve(); await turn();
  assert.equal(f.messages('MODEL_LOADED').length, 0); assert.equal(f.messages('ERROR').at(-1).payload.code, 'RESOURCE_FAILED');
  assert.equal(f.loads[0].signal.aborted, true); assert.ok(f.facts.finishes > 0); f.bridge.dispose();
});

test('DISPOSE aborts resources, removes listeners, acknowledges exactly once and ignores all late work', async () => {
  const pending = deferred(); const f = fixture({ prepareIndex: () => pending.promise }); await f.init();
  f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  const command = f.send('DISPOSE', { reason: 'unmount' });
  assert.equal(f.messages('DISPOSED')[0].requestId, command.requestId); assert.equal(f.listeners.size, 0); assert.equal(f.loads[0].signal.aborted, true);
  pending.resolve(); await turn(); assert.equal(f.messages('MODEL_LOADED').length, 0);
  f.bridge.dispose(); assert.equal(f.messages('DISPOSED').length, 1); assert.equal(f.facts.disposed, 1);
});

test('a saturated command registry still admits replay-safe CANCEL and terminal DISPOSE without growing it', async () => {
  const pending = deferred(); const f = fixture({ prepareIndex: () => pending.promise }); await f.init();
  const load = f.send('LOAD_MODEL', { sessionId: uuid(6) }); await turn();
  for (let i = f.bridge.getState().requests; i < 4096; i++) f.send('CLEAR_ROUTE', { reason: 'user' });
  assert.equal(f.bridge.getState().requests, 4096);
  const before = f.messages('ROUTE_CLEARED').length;
  f.send('CLEAR_ROUTE', { reason: 'user' }); assert.equal(f.messages('ROUTE_CLEARED').length, before);
  const cancel = f.send('CANCEL_REQUEST', { targetRequestId: load.requestId });
  assert.equal(f.messages('REQUEST_CANCELLED').at(-1).payload.outcome, 'cancelled'); assert.equal(f.loads[0].signal.aborted, true);
  f.send(cancel.type, cancel.payload, cancel); assert.equal(f.messages('REQUEST_CANCELLED').length, 1);
  // Exhausting the separate cancellation replay budget still cannot block DISPOSE.
  for (let i = 1; i < 4096; i++) f.send('CANCEL_REQUEST', { targetRequestId: uuid(999999) });
  const cancellations = f.messages('REQUEST_CANCELLED').length;
  f.send('CANCEL_REQUEST', { targetRequestId: uuid(999999) }); assert.equal(f.messages('REQUEST_CANCELLED').length, cancellations);
  f.send('DISPOSE', { reason: 'unmount' }, {}, { source: {} }); assert.equal(f.facts.disposed, 0);
  const dispose = f.send('DISPOSE', { reason: 'unmount' }); pending.resolve(); await turn();
  assert.equal(f.messages('DISPOSED')[0].requestId, dispose.requestId); assert.equal(f.messages('DISPOSED').length, 1);
  assert.equal(f.facts.disposed, 1); assert.equal(f.listeners.size, 0); assert.ok(f.facts.finishes > 0);
  assert.equal(f.messages('MODEL_LOADED').length, 0); assert.equal(f.bridge.getState().requests, 4096);
});


test('passive object GUID reads authorize before and after metadata without changing appearance', async () => {
  const reads = [], guid = '7586ffbb-1d0a-5942-b687-06884123c866';
  const f = fixture({ readObjectGuid: async (id, signal) => { assert.equal(signal.aborted, false); reads.push(id); return guid; } });
  await f.loaded(); const before = f.fetches.length;
  const command = f.send('READ_OBJECT_GUID', { sdkObjectId: 29713 }); await turn();
  assert.deepEqual(f.messages('OBJECT_GUID').at(-1)?.payload, { sdkObjectId: 29713, guid });
  assert.equal(f.messages('OBJECT_GUID').at(-1)?.requestId, command.requestId);
  assert.deepEqual(reads, [29713]);
  assert.equal(f.fetches.slice(before).filter(x => x.url.endsWith('/pathfinder-authorization')).length, 2);
  assert.equal(f.messages('ERROR').length, 0);
  assert.equal(f.messages('ROUTE_CLEARED').length, 0);
});
test('unavailable GUID properties stay recoverable and a later read can succeed', async () => {
  let fail = true;
  const f = fixture({ readObjectGuid: async () => { if (fail) throw Object.assign(new Error('metadata unavailable'), { code: 'OBJECT_GUID_UNAVAILABLE' }); return null; } });
  await f.loaded(); f.send('READ_OBJECT_GUID', { sdkObjectId: 29713 }); await turn();
  assert.equal(f.messages('ERROR').at(-1)?.payload.code, 'OBJECT_GUID_UNAVAILABLE');
  assert.equal(f.states.at(-1).phase, 'loaded');
  fail = false; f.send('READ_OBJECT_GUID', { sdkObjectId: 29713 }); await turn();
  assert.equal(f.messages('OBJECT_GUID').at(-1)?.payload.guid, null);
});


test('rapid GUID hovers retain a foreground slot and capacity refusals never unload the model', async () => {
  const wait = deferred(), reads = [];
  const f = fixture({ readObjectGuid: async id => { reads.push(id); await wait.promise; return null; } });
  await f.loaded(); const first = f.send('READ_OBJECT_GUID', { sdkObjectId: 29713 }); await turn();
  const second = f.send('READ_OBJECT_GUID', { sdkObjectId: 29714 }); await turn();
  const third = f.send('READ_OBJECT_GUID', { sdkObjectId: 29715 }); await turn();
  assert.deepEqual(reads, [29713]);
  for (const request of [second, third]) assert.equal(f.messages('ERROR').find(x => x.requestId === request.requestId)?.payload.code, 'OBJECT_GUID_UNAVAILABLE');
  assert.equal(f.states.at(-1).phase, 'loaded');
  wait.resolve(); await turn();
  assert.equal(f.messages('OBJECT_GUID').at(-1)?.requestId, first.requestId);
  assert.equal(f.states.at(-1).phase, 'loaded');
});
test('a GUID hover while two foreground capabilities are pending remains a local refusal', async () => {
  const wait = deferred();
  const f = fixture({ readTrayRootSelection: async (_signal, beforeCommit) => { await wait.promise; await beforeCommit(); return { objects: [] }; } });
  await f.loaded(); f.send('READ_TRAY_ROOT_SELECTION', {}); f.send('READ_TRAY_ROOT_SELECTION', {}); await turn();
  const guid = f.send('READ_OBJECT_GUID', { sdkObjectId: 29713 }); await turn();
  assert.equal(f.messages('ERROR').find(x => x.requestId === guid.requestId)?.payload.code, 'OBJECT_GUID_UNAVAILABLE');
  assert.equal(f.states.at(-1).phase, 'loaded');
  wait.resolve(); await turn();
  assert.equal(f.messages('TRAY_ROOT_SELECTION').length, 2);
});

test('typed model capture failure preserves numeric context without forwarding SDK text or failing rendered model', async () => {
  const f=fixture({startModelCapture:async()=>{throw Object.assign(Error('PRIVATE-SDK-MESSAGE'),{code:'MODEL_CAPTURE_GEOMETRY_NOT_RESIDENT',objectId:29713,fragmentId:7,privatePath:'secret'});}});
  await f.loaded();f.send('START_MODEL_CAPTURE',{captureId:uuid(901),routeCodes:['BC1'],allowedCategories:['LV'],equipmentNames:[]});await turn();
  const payload=f.messages('ERROR').at(-1).payload;
  assert.equal(payload.code,'MODEL_CAPTURE_GEOMETRY_NOT_RESIDENT');assert.equal(payload.objectId,29713);assert.equal(payload.fragmentId,7);
  assert.equal(payload.retryable,true);assert.equal(JSON.stringify(payload).includes('PRIVATE'),false);assert.equal(Object.hasOwn(payload,'privatePath'),false);
  assert.notEqual(f.states.at(-1).phase,'error');f.bridge.dispose();
});

test('batched model capture still checks authority before and after each packet and discards a revoked packet', async () => {
  let revoked = false;
  const f = fixture({ readModelCapture: async ({ captureId, index, maxEvents }) => {
    assert.equal(maxEvents, 32); revoked = true;
    return { captureId, index, done: true, eventJsons: ['{}', '{}'] };
  }, fetchImpl: async url => url.endsWith('/pathfinder-authorization')
    ? revoked ? new Response('', { status: 403 }) : Response.json({ authorized: true, loadId: uuid(4) })
    : Response.json({ projectId: uuid(2), modelVersionId: uuid(3), loadId: uuid(4), contentFingerprint: 'b'.repeat(64), supportProfile: 'svf-local-7.130.0-v1', format: 'svf', sdkVersion: '7.130.0', entrypoint: 'resources/output/0/0.svf', resourceCount: 1, totalBytes: 1 }) });
  await f.loaded(); const captureId = uuid(118);
  f.send('START_MODEL_CAPTURE', { captureId, routeCodes: ['BC1'], allowedCategories: ['LV'], equipmentNames: [] }); await turn();
  assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 1);
  f.send('READ_MODEL_CAPTURE', { captureId, index: 1, maxEvents: 32 }); await turn();
  assert.equal(f.fetches.filter(value => value.url.endsWith('/pathfinder-authorization')).length, 4);
  assert.equal(f.messages('MODEL_CAPTURE_EVENT').length, 1);
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'ACCESS_REVOKED'); f.bridge.dispose();
});

test('saved point display rechecks authorization and leaves committed route ownership intact', async () => {
  let shown, authorized = 0;
  const f = fixture({ showLocationPoint: async (point, _signal, beforeCommit) => { await beforeCommit(); authorized++; shown = point; } });
  await f.loaded();
  const priorClears = f.facts.clears;
  const command = f.send('SHOW_LOCATION_POINT', { pointProjectMetres: [1, 2, 3] }); await turn();
  assert.deepEqual(shown, [1, 2, 3]); assert.equal(authorized, 1); assert.equal(f.facts.clears, priorClears);
  assert.ok(f.sent.some(({ value }) => value.type === 'LOCATION_POINT_SHOWN' && value.requestId === command.requestId));
  f.bridge.dispose();
});

test('saved point display cannot commit after authorization loss, cancellation or load replacement', async () => {
  for (const mode of ['denied', 'cancel', 'load']) {
    const wait = deferred(); let checks = 0, displayed = 0;
    const f = fixture({ showLocationPoint: async (_point, signal, beforeCommit) => { await wait.promise; if (signal.aborted) throw new DOMException('cancelled', 'AbortError'); await beforeCommit(); displayed++; },
      fetchImpl: async url => url.endsWith('/pathfinder-authorization')
        ? ++checks === 2 && mode === 'denied' ? new Response(null, { status: 403 }) : Response.json({ authorized: true, loadId: uuid(4) }) : descriptorResponse() });
    await f.loaded(); const command = f.send('SHOW_LOCATION_POINT', { pointProjectMetres: [1, 2, 3] }); await turn();
    if (mode === 'cancel') f.send('CANCEL_REQUEST', { targetRequestId: command.requestId });
    if (mode === 'load') f.send('LOAD_MODEL', { sessionId: uuid(6) }, { loadId: uuid(9903) });
    await turn(); wait.resolve(); await turn();
    assert.equal(displayed, 0); assert.equal(f.messages('LOCATION_POINT_SHOWN').length, 0); f.bridge.dispose();
  }
});

test('canonical CAD properties reach only the current owned component and acknowledge after completion', async () => {
  const f = fixture(), calls = [], componentId = uuid(801);
  const metadata = { instanceId: componentId, name: 'BC182 / ' + componentId, actualLengthMm: 3750, widthMm: 300, heightMm: 60, partNumber: 'KL', manufacturer: 'Niedax', purpose: 'LV', componentKind: 'straight', cadAssetId: null, cadRevision: 1 };
  const route = { id: uuid(802), name: 'BC182', purpose: 'LV' };
  const pending = deferred();
  f.handle.cadProperties = async (...args) => { calls.push(args); await pending.promise; };
  await f.loaded();
  const command = f.send('CAD_PROPERTIES', { componentId, metadata, route }); await turn();
  assert.deepEqual(calls, [[componentId, metadata, route]]);
  assert.equal(f.messages('CAD_ACK').some(value => value.requestId === command.requestId), false);
  pending.resolve(); await turn();
  assert.deepEqual(f.messages('CAD_ACK').find(value => value.requestId === command.requestId)?.payload, { componentId, phase: 'properties', received: 0 });
  f.send('CAD_PROPERTIES', { componentId, metadata, route }, { loadId: uuid(999) });
  await turn(); assert.equal(calls.length, 1);
  f.bridge.dispose();
});

test('CAD visibility acknowledges the owned component and rejects stale loads', async () => {
  const f = fixture(), calls = [];
  f.handle.cadVisibility = (id, visible) => calls.push({ id, visible });
  await f.loaded();
  const command = f.send('CAD_VISIBILITY', { componentId: uuid(801), visible: false });
  await turn();
  assert.deepEqual(calls, [{ id: uuid(801), visible: false }]);
  assert.deepEqual(f.messages('CAD_ACK').find(value => value.requestId === command.requestId).payload,
    { componentId: uuid(801), phase: 'visibility', received: 0 });
  f.send('CAD_VISIBILITY', { componentId: uuid(801), visible: true }, { loadId: uuid(999) });
  await turn();
  assert.equal(calls.length, 1);
  f.bridge.dispose();
});

test('source tray Properties assignments replace and clear only the authorized loaded model', async () => {
  const f = fixture(), calls = [];
  f.handle.setTrayAssignments = async (assignments, signal) => { assert.equal(signal.aborted, false); calls.push(assignments); };
  await f.loaded();
  const first = f.send('SET_TRAY_ASSIGNMENTS', { assignments: [{ name: 'B002', objectIds: [23] }] });
  await turn();
  assert.deepEqual(calls, [[{ name: 'B002', objectIds: [23] }]]);
  assert.deepEqual(f.messages('TRAY_ASSIGNMENTS_UPDATED').find(value => value.requestId === first.requestId)?.payload, {});
  f.send('SET_TRAY_ASSIGNMENTS', { assignments: [] }, { loadId: uuid(999) });
  await turn(); assert.equal(calls.length, 1);
  f.send('SET_TRAY_ASSIGNMENTS', { assignments: [] });
  await turn(); assert.deepEqual(calls[1], []);
  f.handle.setTrayAssignments = async () => { throw new Error('Properties unavailable'); };
  f.send('SET_TRAY_ASSIGNMENTS', { assignments: [] });
  await turn();
  assert.equal(f.messages('ERROR').at(-1).payload.code, 'TRAY_ASSIGNMENTS_UNAVAILABLE');
  assert.equal(f.states.at(-1).phase, 'loaded');
  f.bridge.dispose();
});

test('CAD tray Ghost request keeps all component UUIDs and rechecks authority at commit', async () => {
 const f=fixture(); await f.loaded();
 const command=f.send('SHOW_TRAY',{cadComponentIds:[uuid(201),uuid(202)]}); await turn();
 assert.deepEqual(f.facts.cadTray,[uuid(201),uuid(202)]);
 assert.deepEqual(f.messages('TRAY_SHOWN').at(-1),{...command,type:'TRAY_SHOWN'});
 f.bridge.dispose();
 let calls=0,displayed=0;const wait=deferred();
 const rejected=fixture({fetchImpl:async url=>url.endsWith('/pathfinder-authorization')?++calls===1?Response.json({authorized:true,loadId:uuid(4)}):new Response(null,{status:403}):descriptorResponse(),showCadTray:async (_ids,_signal,beforeCommit)=>{await wait.promise;await beforeCommit();displayed++;}});
 await rejected.loaded();rejected.send('SHOW_TRAY',{cadComponentIds:[uuid(201)]});await turn();wait.resolve();await turn();
 assert.equal(displayed,0);assert.equal(rejected.messages('ERROR').at(-1).payload.code,'ACCESS_REVOKED');rejected.bridge.dispose();
});


test('placement picks reauthorize after SDK work and cancellation suppresses late CAD hits', async () => {
 const point=deferred();let count=0;
 const f=fixture({pickPlacementPoint:()=>point.promise,fetchImpl:async url=>url.endsWith('/pathfinder-authorization') ? ++count===1 ? Response.json({authorized:true,loadId:uuid(4)}) : new Response(null,{status:403}) : Response.json({projectId:uuid(2),modelVersionId:uuid(3),loadId:uuid(4),contentFingerprint:'b'.repeat(64),supportProfile:'svf-local-7.130.0-v1',format:'svf',sdkVersion:'7.130.0',entrypoint:'resources/output/0/0.svf',resourceCount:1,totalBytes:1})});
 await f.loaded();f.send('PICK_PLACEMENT_POINT',{allowSource:false,cadInstanceIds:[uuid(10)]});await turn();point.resolve({cadInstanceId:uuid(10),point:[1,2,3],derivation:'picked-surface-point'});await turn();assert.equal(f.messages('PLACEMENT_POINT_PICKED').length,0);assert.equal(f.messages('ERROR').at(-1).payload.code,'ACCESS_REVOKED');f.bridge.dispose();
 const delayed=deferred(),g=fixture({pickPlacementPoint:()=>delayed.promise});await g.loaded();const request=g.send('PICK_PLACEMENT_POINT',{allowSource:true});await turn();g.send('CANCEL_REQUEST',{targetRequestId:request.requestId});delayed.resolve({objectId:2,point:[1,2,3],derivation:'picked-surface-point'});await turn();assert.equal(g.messages('PLACEMENT_POINT_PICKED').length,0);g.bridge.dispose();
});

test('placement Escape refusal preserves the loaded model', async () => {
 const f=fixture({pickPlacementPoint:async()=>{throw Object.assign(new Error('private'),{code:'PICK_CANCELLED'});}});await f.loaded();f.send('PICK_PLACEMENT_POINT',{allowSource:true});await turn();assert.equal(f.messages('ERROR').at(-1).payload.retryable,true);assert.equal(f.states.at(-1).phase,'loaded');f.bridge.dispose();
});
