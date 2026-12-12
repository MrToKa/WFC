import { modelCaptureErrorMessage } from './model-capture-errors.mjs';
import { MODEL_CAPTURE_BATCH_EVENTS, validCaptureBatch, validCaptureEventJson } from './capture-batch.mjs';
import { validateCadProperties } from './cad-properties.mjs';
import { isStagedModelCaptureStart, isModelCaptureInputAppend, validateModelCaptureInputAck } from './capture-input.mjs';
import { validatePreparationDiscoveryRequest, validatePreparationDiscoveryPage, validatePreparationDiscoveryProgress, validatePreparationSlice } from './preparation-input.mjs';
import { validateTrayIdentityRequest, validateTrayIdentityResponse } from './tray-identity.mjs';
import { validateBarrierCaptureRequest } from './barrier-capture.mjs';
import { validateBarrierMultipartFrameRequest, validateBarrierMultipartFramePayload, validateBarrierMultipartStart,
  validateBarrierMultipartIntentControl, validateBarrierMultipartStatus } from './barrier-multipart-protocol.mjs';

export const CHANNEL = 'wfc-routings-viewer';
export const PROTOCOL_VERSION = 1;
export const SDK_VERSION = '7.130.0';
export const MAX_MESSAGE_BYTES = 65536;
// Only an exact validated barrier selection may carry the bounded larger input.
// Geometry still arrives through the existing small capture events.
export const MAX_BARRIER_SELECTION_MESSAGE_BYTES = 4 * 1024 ** 2;
export const FRAME_PATH = '/viewer-runtime/7.130.0/index.html';
export const PARENT_TYPES = Object.freeze(['INIT', 'LOAD_MODEL', 'SHOW_ROUTE', 'READ_ROUTE_GEOMETRY', 'CLEAR_ROUTE', 'ZOOM_ROUTE', 'CANCEL_REQUEST', 'DISPOSE', 'BEGIN_COMPUTED_PATH', 'APPEND_COMPUTED_PATH', 'COMMIT_COMPUTED_PATH', 'PICK_POINT', 'PICK_PLACEMENT_POINT', 'READ_MODEL_OBJECTS', 'READ_PREPARATION_OBJECTS', 'RESOLVE_TRAY_IDENTITIES', 'READ_SELECTION', 'READ_TRAY_ROOT_SELECTION', 'READ_OBJECT_GUID', 'SHOW_LOCATION', 'SHOW_LOCATION_POINT', 'HIDE_LOCATION', 'SHOW_TRAY', 'SET_TRAY_ASSIGNMENTS', 'SET_PATH_TRANSPARENCY', 'START_MODEL_CAPTURE', 'READ_MODEL_CAPTURE', 'START_BARRIER_CAPTURE', 'READ_BARRIER_CAPTURE', 'READ_BARRIER_MULTIPART_FRAME', 'START_BARRIER_MULTIPART', 'STATUS_BARRIER_MULTIPART', 'CANCEL_BARRIER_MULTIPART', 'RECONCILE_BARRIER_MULTIPART', 'CAD_BEGIN', 'CAD_APPEND', 'CAD_COMMIT', 'CAD_TRANSFORM', 'CAD_REMOVE', 'CAD_FOCUS', 'CAD_COLOR', 'CAD_ROUTE', 'CAD_PROPERTIES', 'CAD_VISIBILITY']);
export const FRAME_TYPES = Object.freeze(['HELLO', 'RUNTIME_READY', 'MODEL_PROGRESS', 'MODEL_LOADED', 'ROUTE_RESULT', 'ROUTE_GEOMETRY', 'ROUTE_CLEARED', 'ROUTE_ZOOMED', 'REQUEST_CANCELLED', 'DISPOSED', 'WARNING', 'ERROR', 'COMPUTED_PATH_UPDATED', 'BUNDLE_SEGMENT_PICKED', 'POINT_PICKED', 'PLACEMENT_POINT_PICKED', 'MODEL_OBJECTS', 'PREPARATION_OBJECTS', 'PREPARATION_PROGRESS', 'TRAY_IDENTITIES', 'MODEL_SELECTION', 'TRAY_ROOT_SELECTION', 'OBJECT_GUID', 'LOCATION_SHOWN', 'LOCATION_POINT_SHOWN', 'LOCATION_HIDDEN', 'TRAY_SHOWN', 'TRAY_ASSIGNMENTS_UPDATED', 'PATH_TRANSPARENCY_UPDATED', 'MODEL_CAPTURE_EVENT', 'MODEL_CAPTURE_PROGRESS', 'MODEL_CAPTURE_INPUT_ACK', 'BARRIER_CAPTURE_EVENT', 'BARRIER_CAPTURE_PROGRESS', 'BARRIER_MULTIPART_FRAME', 'BARRIER_MULTIPART_STATUS', 'CAD_ACK']);
export const MAX_PATH_POINTS = 20000;
export const MAX_PATH_CHUNK_POINTS = 128;
// A physical equipment item may use every raw candidate in one complete match scope.
export const MAX_LOCATION_OBJECT_IDS = 4096;
// Existing route foreground plus both complete equipment presentation groups.
export const MAX_PATH_OBJECT_IDS = 512 + 2 * MAX_LOCATION_OBJECT_IDS;
// Only a strict computed-path begin contains this bounded larger ID list.
export const MAX_COMPUTED_PATH_MESSAGE_BYTES = 128 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value);
const text = (value, maximum = 1024) => typeof value === 'string' && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const positiveId = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
export const isCanonicalPoint = value => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 1e9);
const boundedIds = (value, maximum = 512) => Array.isArray(value) && value.length <= maximum && [...value].every(positiveId) && new Set(value).size === value.length;
// Display-only CAD focus, bounded separately from the native object foreground.
export const validateComputedRouteNames = value => Array.isArray(value) && value.length <= MAX_PATH_POINTS
  && [...value].every(name => text(name, 2048) && name.trim().length > 0)
  && new TextEncoder().encode(JSON.stringify(value)).byteLength <= 28 * 1024;
const bounds = value => value === null || exact(value, ['minimum', 'maximum']) && isCanonicalPoint(value.minimum) && isCanonicalPoint(value.maximum) && value.minimum.every((item, i) => item <= value.maximum[i]);
export const isUuid = value => typeof value === 'string' && UUID.test(value);
const nullableUuid = value => value === null || isUuid(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key) && Object.getOwnPropertyDescriptor(value, key)?.get === undefined);
const oneOf = (value, values) => values.includes(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const categories = (value, allowEmpty = false) => Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= 3 && value.every(item => oneOf(item, ['MV', 'LV', 'Control'])) && new Set(value).size === value.length;
const equipmentNames = value => Array.isArray(value) && value.length <= 256 && value.every(item => text(item, 256) && item.trim().length > 0);
function captureRequest(value) {
  if (isStagedModelCaptureStart(value)) return true;
  if (!isUuid(value?.captureId) || !equipmentNames(value?.equipmentNames)) return false;
  if (exact(value, ['captureId', 'preparationSlice', 'equipmentNames'])) return validatePreparationSlice(value.preparationSlice);
  if (exact(value, ['captureId', 'lookupRouteCodes', 'equipmentNames'])) return value.equipmentNames.length === 0 && Array.isArray(value.lookupRouteCodes) && value.lookupRouteCodes.length > 0 && value.lookupRouteCodes.length <= 100 && value.lookupRouteCodes.every(item => text(item, 256) && /^\/[A-Z0-9][A-Z0-9_.-]*$/.test(item) && item !== '/SECONDARY');
  if (exact(value, ['captureId', 'routeCodes', 'allowedCategories', 'equipmentNames'])) return Array.isArray(value.routeCodes) && value.routeCodes.length > 0 && value.routeCodes.length <= 100 && value.routeCodes.every(item => text(item, 256) && item.trim().length > 0) && categories(value.allowedCategories);
  return exact(value, ['captureId', 'routeRules', 'equipmentNames']) && Array.isArray(value.routeRules) && value.routeRules.length > 0 && value.routeRules.length <= 100 && value.routeRules.every(rule => exact(rule, ['id', 'objectIds', 'allowedCategories']) && isUuid(rule.id) && boundedIds(rule.objectIds) && rule.objectIds.length > 0 && categories(rule.allowedCategories, true)) && new Set(value.routeRules.map(rule => rule.id)).size === value.routeRules.length && value.routeRules.reduce((count, rule) => count + rule.objectIds.length, 0) <= 512;
}

const invalidRouting = () => { const error = new Error('The route contains invalid identifiers or exceeds the allowed size.'); error.code = 'ROUTE_INVALID'; throw error; };
export function normalizeRoutingKey(token) {
  if (typeof token !== 'string') invalidRouting();
  const key = token.normalize('NFKC').trim().replace(/^\/+|\/+$/g, '').toUpperCase();
  if (!key || /[\/\u0000-\u001f\u007f]/.test(key)) invalidRouting();
  return key;
}

export function parseRouting(rawRouting) {
  const invalid = invalidRouting;
  if (typeof rawRouting !== 'string' || rawRouting.length > 8000) invalid();
  const segments = [], ignored = [];
  let segmentIndex = 0;
  for (const part of rawRouting.split('/')) {
    const token = part.trim();
    if (!token) continue;
    const key = normalizeRoutingKey(token);
    if (key === 'SECONDARY') ignored.push({ segmentIndex, token, reason: 'SECONDARY' });
    else { segments.push({ segmentIndex, token, key }); if (segments.length > 100) invalid(); }
    segmentIndex++;
  }
  return { segments, ignored };
}

/** A complete display-only snapshot, bounded below the standard envelope limit. */
export function validateTrayAssignments(value) {
  try {
    return Array.isArray(value) && value.length <= 512
      && value.every(entry => exact(entry, ['name', 'objectIds']) && text(entry.name, 200)
        && entry.name.trim().length > 0 && Array.isArray(entry.objectIds) && entry.objectIds.length > 0
        && entry.objectIds.length <= 512 && boundedIds(entry.objectIds))
      && value.reduce((count, entry) => count + entry.objectIds.length, 0) <= 4096
      && new TextEncoder().encode(JSON.stringify(value)).byteLength <= 60000;
  } catch { return false; }
}

export function validateBootstrap(search) {
  if (typeof search !== 'string' || search.length > 200) return null;
  const params = new URLSearchParams(search);
  if ([...params].length !== 2 || params.getAll('instanceId').length !== 1 || params.getAll('projectId').length !== 1) return null;
  const instanceId = params.get('instanceId'), projectId = params.get('projectId');
  return isUuid(instanceId) && isUuid(projectId) ? { instanceId, projectId } : null;
}

export function validateDescriptor(value, identity) {
  if (!exact(value, ['projectId', 'modelVersionId', 'loadId', 'contentFingerprint', 'supportProfile', 'format', 'sdkVersion', 'entrypoint', 'resourceCount', 'totalBytes'])) return null;
  if (!isUuid(value.projectId) || !isUuid(value.modelVersionId) || !isUuid(value.loadId) ||
      value.projectId !== identity.projectId || value.modelVersionId !== identity.modelVersionId || value.loadId !== identity.loadId ||
      typeof value.contentFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.contentFingerprint) ||
      value.supportProfile !== 'svf-local-7.130.0-v1' || value.format !== 'svf' || value.sdkVersion !== SDK_VERSION ||
      value.entrypoint !== 'resources/output/0/0.svf' || !integer(value.resourceCount) || value.resourceCount < 1 || value.resourceCount > 100000 ||
      !integer(value.totalBytes) || value.totalBytes > 8589934592) return null;
  return { ...value };
}

function source(value) {
  return oneOf(value.source, ['manual', 'cable']) && (value.source === 'manual' ? value.cableId === null : isUuid(value.cableId));
}
function warning(value) {
  return exact(value, ['code', 'message', 'segmentIndex']) && code(value.code) && text(value.message) && (value.segmentIndex === null || integer(value.segmentIndex) && value.segmentIndex < 8000);
}
function routeResult(value) {
  if (!exact(value, ['rawRouting', 'source', 'cableId', 'segments', 'ignored', 'drawableCount', 'lineCount', 'warnings']) || !source(value)) return false;
  let parsed;
  try { parsed = parseRouting(value.rawRouting); } catch { return false; }
  if (!Array.isArray(value.segments) || value.segments.length !== parsed.segments.length || !Array.isArray(value.ignored) || value.ignored.length !== parsed.ignored.length ||
      !Array.isArray(value.warnings) || value.warnings.length > 100 || !value.warnings.every(warning) || !integer(value.drawableCount) || !integer(value.lineCount)) return false;
  if (!value.segments.every((entry, index) => {
    const expected = parsed.segments[index];
    if (!exact(entry, ['segmentIndex', 'token', 'key', 'model']) || entry.segmentIndex !== expected.segmentIndex || entry.token !== expected.token || entry.key !== expected.key ||
        !exact(entry.model, ['state', 'matchCount', 'drawable']) || !integer(entry.model.matchCount) || typeof entry.model.drawable !== 'boolean') return false;
    return entry.model.state === 'found' ? entry.model.matchCount === 1 : entry.model.state === 'missing' ? entry.model.matchCount === 0 && !entry.model.drawable : entry.model.state === 'ambiguous' && entry.model.matchCount > 1 && !entry.model.drawable;
  })) return false;
  if (!value.ignored.every((entry, index) => exact(entry, ['segmentIndex', 'token', 'reason']) && entry.segmentIndex === parsed.ignored[index].segmentIndex && entry.token === parsed.ignored[index].token && entry.reason === 'SECONDARY')) return false;
  return value.drawableCount === value.segments.filter(entry => entry.model.drawable).length && (value.drawableCount > 0 || value.lineCount === 0);
}

const cadCoordinate = v => Number.isFinite(v) && Math.abs(v) <= 1e9;
const cadTransform = t => exact(t, ['positionMm', 'rotation']) &&
  exact(t.positionMm, ['x', 'y', 'z']) && Object.values(t.positionMm).every(cadCoordinate) &&
  exact(t.rotation, ['x', 'y', 'z', 'w']) && Object.values(t.rotation).every(v => Number.isFinite(v) && Math.abs(v) <= 1) &&
  Math.abs(Object.values(t.rotation).reduce((sum, v) => sum + v * v, 0) - 1) <= 1e-6;
const cadComponent = v => isUuid(v.componentId);

function payload(type, value) {
  switch (type) {
    case 'CAD_BEGIN': return exact(value, ['componentId', 'totalChars', 'transform']) &&
      cadComponent(value) && integer(value.totalChars) && value.totalChars > 0 && value.totalChars <= 16 * 1024 * 1024 && cadTransform(value.transform);
    case 'CAD_APPEND': return exact(value, ['componentId', 'offset', 'chunk']) &&
      cadComponent(value) && integer(value.offset) && value.offset < 16 * 1024 * 1024 &&
      typeof value.chunk === 'string' && value.chunk.length > 0 && value.chunk.length <= 12000;
    case 'CAD_COMMIT': case 'CAD_REMOVE': case 'CAD_FOCUS': return exact(value, ['componentId']) && cadComponent(value);
    case 'CAD_TRANSFORM': return exact(value, ['componentId', 'transform']) && cadComponent(value) && cadTransform(value.transform);
    case 'CAD_PROPERTIES': return exact(value, ['componentId', 'metadata', 'route']) && validateCadProperties(value.componentId, value.metadata, value.route);
    case 'CAD_ROUTE': return exact(value, ['componentId', 'routeName']) && cadComponent(value) && text(value.routeName, 200) && value.routeName.trim().length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(value.routeName);
    case 'CAD_COLOR': return exact(value, ['componentId', 'color']) && cadComponent(value) &&
      typeof value.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.color);
    case 'CAD_VISIBILITY': return exact(value, ['componentId', 'visible']) && cadComponent(value) && typeof value.visible === 'boolean';
    case 'CAD_ACK': return exact(value, ['componentId', 'phase', 'received']) && cadComponent(value) &&
      oneOf(value.phase, ['begun', 'appended', 'displayed', 'moved', 'removed', 'focused', 'colored', 'route', 'properties', 'visibility']) &&
      integer(value.received) && value.received <= 16 * 1024 * 1024;
    case 'READ_BARRIER_MULTIPART_FRAME': return validateBarrierMultipartFrameRequest(value);
    case 'BARRIER_MULTIPART_FRAME': return validateBarrierMultipartFramePayload(value);
    case 'START_BARRIER_MULTIPART': return validateBarrierMultipartStart(value);
    case 'STATUS_BARRIER_MULTIPART': case 'CANCEL_BARRIER_MULTIPART': case 'RECONCILE_BARRIER_MULTIPART': return validateBarrierMultipartIntentControl(value);
    case 'BARRIER_MULTIPART_STATUS': return validateBarrierMultipartStatus(value);
    case 'RESOLVE_TRAY_IDENTITIES': return validateTrayIdentityRequest(value);
    case 'TRAY_IDENTITIES': return validateTrayIdentityResponse(value);
    case 'READ_PREPARATION_OBJECTS': return validatePreparationDiscoveryRequest(value);
    case 'PREPARATION_OBJECTS': return validatePreparationDiscoveryPage(value);
    case 'PREPARATION_PROGRESS': return validatePreparationDiscoveryProgress(value);
    case 'START_MODEL_CAPTURE': return captureRequest(value);
    case 'START_BARRIER_CAPTURE': return validateBarrierCaptureRequest(value);
    case 'READ_BARRIER_CAPTURE': return exact(value, ['captureId', 'index']) && isUuid(value.captureId) && integer(value.index) && value.index < 3000;
    case 'READ_OBJECT_GUID': return exact(value, ['sdkObjectId']) && positiveId(value.sdkObjectId);
    case 'OBJECT_GUID': return exact(value, ['sdkObjectId', 'guid']) && positiveId(value.sdkObjectId) && nullableUuid(value.guid);
    case 'READ_SELECTION': return exact(value, []);
    case 'READ_TRAY_ROOT_SELECTION': return exact(value, []);
    case 'TRAY_ROOT_SELECTION': return exact(value, ['objects']) && Array.isArray(value.objects) && value.objects.length <= 512
      && value.objects.every(object => exact(object, ['objectId']) && positiveId(object.objectId))
      && new Set(value.objects.map(object => object.objectId)).size === value.objects.length;
    case 'HIDE_LOCATION': case 'LOCATION_HIDDEN': return exact(value, []);
    case 'SHOW_LOCATION_POINT': case 'LOCATION_POINT_SHOWN': return exact(value, ['pointProjectMetres']) && isCanonicalPoint(value.pointProjectMetres);
    case 'SHOW_LOCATION': case 'LOCATION_SHOWN': {
      const keys = ['sdkObjectId'];
      if (Object.hasOwn(value, 'sdkObjectIds')) {
        keys.push('sdkObjectIds');
        if (!boundedIds(value.sdkObjectIds, MAX_LOCATION_OBJECT_IDS) || !value.sdkObjectIds.length || value.sdkObjectIds[0] !== value.sdkObjectId
          || !value.sdkObjectIds.every((id, at) => at === 0 || id > value.sdkObjectIds[at - 1])) return false;
      }
      if (Object.hasOwn(value, 'surfacePoint')) {
        keys.push('surfacePoint');
        if (!isCanonicalPoint(value.surfacePoint)) return false;
      }
      return exact(value, keys) && positiveId(value.sdkObjectId);
    }
    case 'SET_TRAY_ASSIGNMENTS': return exact(value, ['assignments']) && validateTrayAssignments(value.assignments);
    case 'TRAY_ASSIGNMENTS_UPDATED': return exact(value, []);
    case 'SHOW_TRAY': case 'TRAY_SHOWN': if (exact(value, ['cadComponentIds'])) return Array.isArray(value.cadComponentIds) && value.cadComponentIds.length > 0 && value.cadComponentIds.length <= 200 && new Set(value.cadComponentIds).size === value.cadComponentIds.length && value.cadComponentIds.every(id => UUID.test(id)); return (exact(value, ['sdkObjectIds']) || exact(value, ['sdkObjectIds', 'highlight']) && value.highlight === true) && Array.isArray(value.sdkObjectIds) && value.sdkObjectIds.length > 0 && value.sdkObjectIds.length <= 512 && boundedIds([...value.sdkObjectIds]);
    case 'MODEL_SELECTION': return exact(value, ['coordinateFrame', 'metresPerDisplayUnit', 'globalOffsetMetres', 'objects']) && payload('MODEL_OBJECTS', { cursor: 0, nextCursor: null, complete: true, query: '', ...value }) && new Set(value.objects.map(object => object.objectId)).size === value.objects.length;
    case 'SET_PATH_TRANSPARENCY': case 'PATH_TRANSPARENCY_UPDATED': return exact(value, ['routeRequestId', 'percent']) && isUuid(value.routeRequestId) && integer(value.percent) && value.percent <= 100;
    case 'READ_MODEL_CAPTURE': return isModelCaptureInputAppend(value) || (exact(value, ['captureId', 'index']) || exact(value, ['captureId', 'index', 'maxEvents']) && integer(value.maxEvents) && value.maxEvents >= 1 && value.maxEvents <= MODEL_CAPTURE_BATCH_EVENTS) && isUuid(value.captureId) && integer(value.index) && value.index < 3000;
    case 'MODEL_CAPTURE_INPUT_ACK': return validateModelCaptureInputAck(value);
    case 'BARRIER_CAPTURE_EVENT': return exact(value, ['captureId', 'index', 'done', 'eventJson']) && isUuid(value.captureId) && integer(value.index) && value.index < 3000 && typeof value.done === 'boolean' && validCaptureEventJson(value.eventJson);
    case 'MODEL_CAPTURE_EVENT': return isUuid(value.captureId) && integer(value.index) && value.index < 3000 && typeof value.done === 'boolean'
      && (exact(value, ['captureId', 'index', 'done', 'eventJson']) && validCaptureEventJson(value.eventJson) || exact(value, ['captureId', 'index', 'done', 'eventJsons']) && validCaptureBatch(value));
    case 'BARRIER_CAPTURE_PROGRESS': case 'MODEL_CAPTURE_PROGRESS': return exact(value, ['captureId', 'phase', 'loaded', 'total']) && isUuid(value.captureId) && oneOf(value.phase, ['index', 'properties', 'geometry']) && integer(value.loaded) && integer(value.total) && value.loaded <= value.total && value.total <= 1000000;
    case 'BEGIN_COMPUTED_PATH': return (exact(value, ['pathId', 'pointCount', 'objectIds']) || (exact(value, ['pathId', 'pointCount', 'objectIds', 'routeNames']) || exact(value, ['pathId', 'pointCount', 'objectIds', 'routeNames', 'segmentPairs']) && value.segmentPairs === true && value.pointCount % 2 === 0) && validateComputedRouteNames(value.routeNames)) && isUuid(value.pathId) && integer(value.pointCount) && value.pointCount >= 1 && value.pointCount <= MAX_PATH_POINTS && boundedIds(value.objectIds, MAX_PATH_OBJECT_IDS);
    case 'APPEND_COMPUTED_PATH': return exact(value, ['pathId', 'offset', 'points']) && isUuid(value.pathId) && integer(value.offset) && value.offset < MAX_PATH_POINTS && Array.isArray(value.points) && value.points.length > 0 && value.points.length <= MAX_PATH_CHUNK_POINTS && value.points.every(isCanonicalPoint);
    case 'COMMIT_COMPUTED_PATH': return exact(value, ['pathId']) && isUuid(value.pathId);
    case 'COMPUTED_PATH_UPDATED': return exact(value, ['pathId', 'phase', 'received']) && isUuid(value.pathId) && oneOf(value.phase, ['begun', 'appended', 'displayed']) && integer(value.received) && value.received <= MAX_PATH_POINTS;
    case 'PICK_POINT': return exact(value, []) || exact(value, ['sdkObjectId']) && positiveId(value.sdkObjectId);
    case 'PICK_PLACEMENT_POINT': return (exact(value, ['allowSource']) || exact(value, ['allowSource', 'cadInstanceIds'])) && typeof value.allowSource === 'boolean' && (value.cadInstanceIds === undefined || Array.isArray(value.cadInstanceIds) && (value.allowSource || value.cadInstanceIds.length > 0) && value.cadInstanceIds.length <= 200 && new Set(value.cadInstanceIds).size === value.cadInstanceIds.length && value.cadInstanceIds.every(isUuid));
    case 'PLACEMENT_POINT_PICKED': return (exact(value, ['cadInstanceId', 'point', 'derivation']) && isUuid(value.cadInstanceId) || exact(value, ['objectId', 'point', 'derivation']) && positiveId(value.objectId)) && isCanonicalPoint(value.point) && value.derivation === 'picked-surface-point';
    case 'POINT_PICKED': return exact(value, ['objectId', 'point', 'derivation']) && positiveId(value.objectId) && isCanonicalPoint(value.point) && value.derivation === 'picked-surface-point';
    case 'READ_MODEL_OBJECTS': return exact(value, ['cursor', 'limit', 'query']) && integer(value.cursor) && value.cursor <= 1000000 && integer(value.limit) && value.limit > 0 && value.limit <= 16 && text(value.query, 256);
    case 'MODEL_OBJECTS': return exact(value, ['cursor', 'nextCursor', 'complete', 'query', 'coordinateFrame', 'metresPerDisplayUnit', 'globalOffsetMetres', 'objects']) && integer(value.cursor) && (value.nextCursor === null || integer(value.nextCursor) && value.nextCursor > value.cursor && value.nextCursor <= 1000000) && typeof value.complete === 'boolean' && value.complete === (value.nextCursor === null) && text(value.query, 256) && value.coordinateFrame === 'world-metres-z-up' && Number.isFinite(value.metresPerDisplayUnit) && value.metresPerDisplayUnit > 0 && isCanonicalPoint(value.globalOffsetMetres) && Array.isArray(value.objects) && value.objects.length <= 16 && value.objects.every(item => exact(item, ['objectId', 'parentId', 'name', 'externalId', 'bounds', 'bottomCentre', 'derivation', 'nativeVisibility', 'properties', 'propertiesTruncated']) && positiveId(item.objectId) && (item.parentId === null || positiveId(item.parentId)) && text(item.name, 2048) && (item.externalId === null || text(item.externalId, 2048)) && bounds(item.bounds) && (item.bottomCentre === null || isCanonicalPoint(item.bottomCentre)) && item.derivation === 'display-aabb-bottom-centre' && item.nativeVisibility === 'unknown' && typeof item.propertiesTruncated === 'boolean' && Array.isArray(item.properties) && item.properties.length <= 8 && item.properties.every(property => exact(property, ['name', 'value']) && text(property.name, 256) && text(property.value, 768)));
    case 'HELLO': return exact(value, ['supportedProtocolVersions', 'sdkVersion']) && Array.isArray(value.supportedProtocolVersions) && same(value.supportedProtocolVersions, [1]) && value.sdkVersion === SDK_VERSION;
    case 'INIT': return exact(value, ['locale', 'expectedSdkVersion']) && oneOf(value.locale, ['en', 'bg']) && value.expectedSdkVersion === SDK_VERSION;
    case 'RUNTIME_READY': return (exact(value, ['sdkVersion']) || exact(value, ['sdkVersion', 'modelCaptureBatch']) && value.modelCaptureBatch === true) && value.sdkVersion === SDK_VERSION;
    case 'LOAD_MODEL': return exact(value, ['sessionId']) && isUuid(value.sessionId);
    case 'READ_ROUTE_GEOMETRY':
    case 'SHOW_ROUTE': {
      const keys = ['rawRouting', 'source', 'cableId'];
      if (!record(value)) return false;
      if (Object.hasOwn(value, 'endpoints')) keys.push('endpoints');
      if (Object.hasOwn(value, 'endpointObjectIds')) keys.push('endpointObjectIds');
      if (!exact(value, keys) || keys.length > 3 && value.source !== 'cable') return false;
      if (keys.includes('endpoints') && !((exact(value.endpoints, ['from']) || exact(value.endpoints, ['to'])
        || exact(value.endpoints, ['from', 'to'])) && Object.values(value.endpoints).every(isCanonicalPoint))) return false;
      if (keys.includes('endpointObjectIds') && !boundedIds(value.endpointObjectIds, 2 * MAX_LOCATION_OBJECT_IDS)) return false;
      return typeof value.rawRouting === 'string' && value.rawRouting.length <= 8000 && source(value);
    }
    case 'CLEAR_ROUTE': return (exact(value, ['reason']) || exact(value, ['reason', 'preserveCamera']) || exact(value, ['reason', 'preserveSelection']) || exact(value, ['reason', 'preserveCamera', 'preserveSelection']))
      && (!Object.hasOwn(value, 'preserveCamera') || typeof value.preserveCamera === 'boolean')
      && (!Object.hasOwn(value, 'preserveSelection') || typeof value.preserveSelection === 'boolean') && oneOf(value.reason, ['user', 'empty', 'selection', 'model-change', 'logout']);
    case 'ZOOM_ROUTE': case 'ROUTE_ZOOMED': return exact(value, ['routeRequestId']) && isUuid(value.routeRequestId);
    case 'CANCEL_REQUEST': return exact(value, ['targetRequestId']) && isUuid(value.targetRequestId);
    case 'REQUEST_CANCELLED': return exact(value, ['targetRequestId', 'outcome']) && isUuid(value.targetRequestId) && oneOf(value.outcome, ['cancelled', 'already-finished', 'unknown']);
    case 'DISPOSE': return exact(value, ['reason']) && oneOf(value.reason, ['unmount', 'project-change', 'logout', 'reload']);
    case 'DISPOSED': case 'ROUTE_CLEARED': return exact(value, []);
    case 'MODEL_PROGRESS': return exact(value, ['phase', 'loaded', 'total']) && oneOf(value.phase, ['runtime', 'resources', 'model', 'index']) && Number.isFinite(value.loaded) && value.loaded >= 0 && (value.total === null || Number.isFinite(value.total) && value.total >= value.loaded);
    case 'MODEL_LOADED': return exact(value, ['sdkVersion', 'format', 'nodeIndexReady']) && value.sdkVersion === SDK_VERSION && value.format === 'svf' && value.nodeIndexReady === true;
    case 'BUNDLE_SEGMENT_PICKED': return exact(value, ['index']) && (value.index === null || integer(value.index) && value.index < MAX_PATH_POINTS / 2);
    case 'ROUTE_GEOMETRY': return exact(value, ['lines', 'objectIds', 'complete']) && typeof value.complete === 'boolean'
      && boundedIds(value.objectIds, MAX_PATH_OBJECT_IDS) && Array.isArray(value.lines) && value.lines.length <= MAX_PATH_POINTS
      && value.lines.every(line => Array.isArray(line) && line.length > 0 && line.every(isCanonicalPoint))
      && value.lines.reduce((sum, line) => sum + line.length, 0) <= MAX_PATH_POINTS;
    case 'ROUTE_RESULT': return routeResult(value);
    case 'WARNING': return warning(value);
    case 'ERROR': return (exact(value, ['code', 'message', 'retryable', 'operation']) || modelCaptureErrorMessage(value?.code) !== null && exact(value, ['code', 'message', 'retryable', 'operation', ...(['objectId', 'fragmentId'].filter(key => Object.hasOwn(value, key)))]) && ['objectId', 'fragmentId'].every(key => !Object.hasOwn(value, key) || integer(value[key]) && value[key] <= 2147483647)) && code(value.code) && text(value.message) && typeof value.retryable === 'boolean' && typeof value.operation === 'string' && /^[A-Z_]{1,64}$/.test(value.operation);
    default: return false;
  }
}

export function validateEnvelope(value, direction) {
  try {
    if (direction !== undefined && !oneOf(direction, ['parent-to-frame', 'frame-to-parent'])) return null;
    if (!exact(value, ['channel', 'protocolVersion', 'instanceId', 'projectId', 'modelVersionId', 'loadId', 'requestId', 'type', 'payload']) ||
        value.channel !== CHANNEL || value.protocolVersion !== PROTOCOL_VERSION || !isUuid(value.instanceId) || !isUuid(value.projectId) || !isUuid(value.requestId) ||
        !nullableUuid(value.modelVersionId) || !nullableUuid(value.loadId) || (value.modelVersionId === null) !== (value.loadId === null)) return null;
    const allowed = direction === 'parent-to-frame' ? PARENT_TYPES : direction === 'frame-to-parent' ? FRAME_TYPES : [...PARENT_TYPES, ...FRAME_TYPES];
    if (!allowed.includes(value.type) || !payload(value.type, value.payload)) return null;
    if (value.type.includes('BARRIER_CAPTURE') && (value.modelVersionId === null || value.type === 'START_BARRIER_CAPTURE' && (value.payload.scope.projectId !== value.projectId || value.payload.scope.modelVersionId !== value.modelVersionId))) return null;
    if (value.type.includes('BARRIER_MULTIPART') && (value.modelVersionId === null
      || value.type === 'READ_BARRIER_MULTIPART_FRAME' && (value.payload.projectId !== value.projectId || value.payload.modelVersionId !== value.modelVersionId)
      || value.type === 'BARRIER_MULTIPART_FRAME' && (value.payload.frameObservation.projectId !== value.projectId
        || value.payload.frameObservation.modelVersionId !== value.modelVersionId || value.payload.frameObservation.loadId !== value.loadId))) return null;
    const handshake = ['HELLO', 'INIT', 'RUNTIME_READY'].includes(value.type);
    if (handshake ? value.modelVersionId !== null : ['LOAD_MODEL', 'MODEL_PROGRESS', 'MODEL_LOADED', 'SHOW_ROUTE', 'READ_ROUTE_GEOMETRY', 'ROUTE_GEOMETRY', 'ROUTE_RESULT', 'ZOOM_ROUTE', 'ROUTE_ZOOMED', 'BEGIN_COMPUTED_PATH', 'APPEND_COMPUTED_PATH', 'COMMIT_COMPUTED_PATH', 'COMPUTED_PATH_UPDATED', 'PICK_POINT', 'PICK_PLACEMENT_POINT', 'POINT_PICKED', 'PLACEMENT_POINT_PICKED', 'READ_MODEL_OBJECTS', 'MODEL_OBJECTS', 'READ_PREPARATION_OBJECTS', 'PREPARATION_OBJECTS', 'PREPARATION_PROGRESS', 'RESOLVE_TRAY_IDENTITIES', 'TRAY_IDENTITIES', 'READ_SELECTION', 'MODEL_SELECTION', 'READ_TRAY_ROOT_SELECTION', 'TRAY_ROOT_SELECTION', 'READ_OBJECT_GUID', 'OBJECT_GUID', 'SHOW_LOCATION', 'SHOW_LOCATION_POINT', 'HIDE_LOCATION', 'LOCATION_SHOWN', 'LOCATION_POINT_SHOWN', 'LOCATION_HIDDEN', 'SHOW_TRAY', 'TRAY_SHOWN', 'SET_TRAY_ASSIGNMENTS', 'TRAY_ASSIGNMENTS_UPDATED', 'SET_PATH_TRANSPARENCY', 'PATH_TRANSPARENCY_UPDATED', 'START_MODEL_CAPTURE', 'READ_MODEL_CAPTURE', 'MODEL_CAPTURE_EVENT', 'MODEL_CAPTURE_PROGRESS', 'MODEL_CAPTURE_INPUT_ACK', 'CAD_BEGIN', 'CAD_APPEND', 'CAD_COMMIT', 'CAD_TRANSFORM', 'CAD_REMOVE', 'CAD_FOCUS', 'CAD_COLOR', 'CAD_ROUTE', 'CAD_PROPERTIES', 'CAD_VISIBILITY', 'CAD_ACK'].includes(value.type) && value.modelVersionId === null) return null;
    const serialized = JSON.stringify(value);
    const maximumBytes = value.type === 'START_BARRIER_CAPTURE' ? MAX_BARRIER_SELECTION_MESSAGE_BYTES
      : value.type === 'ROUTE_GEOMETRY' ? 2 * 1024 * 1024
      : value.type === 'BEGIN_COMPUTED_PATH' || value.type === 'SHOW_ROUTE' && value.payload.endpointObjectIds
        ? MAX_COMPUTED_PATH_MESSAGE_BYTES : MAX_MESSAGE_BYTES;
    if (new TextEncoder().encode(serialized).byteLength > maximumBytes) return null;
    return JSON.parse(serialized);
  } catch { return null; }
}
