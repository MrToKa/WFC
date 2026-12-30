import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as hashes from '../utils/sha256';
import * as http from './http';
import * as api from './pathfinderCableEndpoints';
import { runGvlStage4, validateGvlStage4Pack } from './gvlStage4';

const id = (n: number) => '70000000-0000-4000-8000-' + n.toString().padStart(12, '0');
const projectId = 'da667921-1f13-4c1d-9f87-063d127b98ce';
const current = { modelVersionId: id(1), selectionRevision: '2', contentFingerprint: 'a'.repeat(64),
  aggregateId: id(2), artifactId: id(3), projectionSha256: 'b'.repeat(64), captureFrameId: id(4), geometryRevision: '19', traceId: id(5) };
const barrierScope = { projectId, captureFrameId: current.captureFrameId, modelVersionId: current.modelVersionId,
  selectionRevision: '2', contentFingerprint: current.contentFingerprint, captureFrameSha256: 'c'.repeat(64), coordinateFrame: 'canonical-world-metres' };
const pack = {
  projectId, current, resultsSha256: '405440ad989e9268e92be4570b3a41e04f65b96cc15169ca0ce49739d2fa2b81',
  preferences: { secondaryDistanceMeters: 2, preferVerticalApproach: true, barrierRouting: { schemaVersion: 'wfc.pf.barrier-admission-intent.v1',
    scope: barrierScope, expectedRegistryRevision: '4', drillThroughWalls: false, expectedSnapshot: {
      snapshotId: id(9), scope: barrierScope, registryRevision: '4', contentSha256: 'e'.repeat(64), mode: 'explicit-empty' } } },
  rows: Array.from({ length: 279 }, (_, i) => ({ name: 'Pump ' + i, locationId: id(100+i), locationRevision: '1',
    objectIds: [100+i], pointMetres: [2,3,4], equipmentTag: 'P'+i, method: 'pid-equipment', documentPages: [2],
    cables: [{ id: id(1000+i), end: 'to', originalName: 'Pump '+i }] })),
  protectedNames: Array.from({length:75}, (_, i) => 'Unknown '+i), affectedCableIds: [], eligibleCableIds: [],
};
const opts = { projectId, accountId: id(10), token: 'synthetic', pack };

function allowFixture() {
  const pin = '36bd34bfb2474693332ec95d5d851c1e357f426b678f84f9f0a55e5ef35768d1';
  vi.spyOn(hashes, 'digestSha256').mockResolvedValue(Uint8Array.from(Buffer.from(pin, 'hex')).buffer);
}
function fakeRead(head: unknown = null) {
  vi.spyOn(api, 'fetchCableEndpointContext').mockImplementation(async (_p, _t, cableId) => {
    const row = pack.rows.find(r => r.cables[0].id === cableId)!;
    if (row !== pack.rows[0]) throw new Error('Test boundary after first save');
    return { cableId, end: 'to', projectId, location: { id:row.locationId, revision:'1' }, logicalName:row.name,
      logicalKey:row.name.toUpperCase(), registryRevision:'2737', current, canBind:true, cableWriteRevision:'7',
      contextSha256:'d'.repeat(64), head } as api.CableEndpointContext;
  });
  vi.spyOn(api, 'fetchCableEndpointSelection').mockResolvedValue({ selection: {
    status:'unavailable', reasonCodes:['SDK_OBJECT_NOT_RETAINED'] } } as api.CableEndpointSelectionResponse);
}

describe('GVL244 reviewed assignment batch', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('location', { hostname:'localhost', port:'5181', origin:'http://localhost:5181' });
    vi.spyOn(http, 'getApiBaseUrl').mockReturnValue('http://localhost:5181');
    vi.stubGlobal('navigator',{ locks: { request: (_key: string, _options: unknown, run:(lock:object)=>unknown) => run({}) } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('rejects an unapproved package before reading any WFC data', async () => {
    const read = vi.spyOn(api, 'fetchCableEndpointContext');
    await expect(runGvlStage4(opts)).rejects.toThrow('differs');
    expect(read).not.toHaveBeenCalled();
  });
  it('rejects overlap with protected locations before writing', async () => {
    allowFixture();
    await expect(validateGvlStage4Pack({ ...pack, protectedNames:[pack.rows[2].name,...pack.protectedNames.slice(1)] }))
      .rejects.toThrow('Invalid approved location');
  });
  it('stops at a concurrent assignment', async () => {
    allowFixture(); fakeRead({id:id(50)});
    const save = vi.spyOn(api, 'saveCableEndpoint');
    await expect(runGvlStage4(opts)).rejects.toThrow('binding state changed');
    expect(save).not.toHaveBeenCalled();
  });
  it('recovers transient 503 reads on the normal selection API', async () => {
    allowFixture(); fakeRead();
    vi.mocked(api.fetchCableEndpointSelection).mockRejectedValueOnce(new api.CableEndpointApiError('LOCK_TIMEOUT', 503, 'Busy'));
    vi.spyOn(api, 'saveCableEndpoint').mockRejectedValueOnce(new api.CableEndpointApiError('CABLE_ENDPOINT_UNAVAILABLE',409,'State changed','refused'));
    await expect(runGvlStage4(opts)).rejects.toThrow('409 / CABLE_ENDPOINT_UNAVAILABLE');
    expect(api.fetchCableEndpointSelection).toHaveBeenCalledTimes(2);
    expect(api.saveCableEndpoint).toHaveBeenCalledTimes(1);
  });
  it('reconciles the original key before considering a new request for a stale originating cable', async () => {
    allowFixture(); fakeRead();
    vi.spyOn(api, 'saveCableEndpoint').mockRejectedValueOnce(new api.CableEndpointApiError('CABLE_ENDPOINT_CONTEXT_CHANGED',409,'Stale','refused'));
    const close = vi.spyOn(api, 'closePendingCableEndpoint').mockResolvedValueOnce({status:'closed'} as api.CableEndpointRecovery);
    await expect(runGvlStage4(opts)).rejects.toThrow('more than its originating cable revision');
    expect(close.mock.calls[0][4]).toEqual(vi.mocked(api.saveCableEndpoint).mock.calls[0][4]);
    expect(api.saveCableEndpoint).toHaveBeenCalledTimes(1);
  });
  it('replays the exact saved request after a lost response and retains its impact receipt', async () => {
    allowFixture(); fakeRead();
    const row = pack.rows[0], impact = id(700);
    const head = {status:'confirmed',id:id(800),contentSha256:'e'.repeat(64)};
    const receipt = { locationId:row.locationId, impact:{cableIds:[row.cables[0].id]},
      locationImpact:{id:impact}, binding:{registryRevision:'2738',locationRevision:'1',binding:head} } as api.CableEndpointReceipt;
    const save = vi.spyOn(api, 'saveCableEndpoint').mockRejectedValueOnce(new Error('Lost response')).mockResolvedValueOnce(receipt);
    await expect(runGvlStage4(opts)).rejects.toThrow('Test boundary');
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0][4]).toEqual(save.mock.calls[1][4]);
    expect(save.mock.calls[0][4]).toMatchObject({schemaVersion:'wfc.pf.cable-endpoint-command.v4', expectedHeadId:null,
      selection:{mode:'fixed-world', displaySdkObjectId:100,pointProjectMetres:[2,3,4]}, automaticPairPolicy:{mode:'when-both-empty-or-unchanged-automatic'}});
    vi.spyOn(api, 'verifyCableEndpointReceipt').mockResolvedValue(receipt);
    const currentContext = {current,logicalKey:row.name.toUpperCase(),location:{id:row.locationId, revision:'1'},head} as api.CableEndpointContext;
    vi.mocked(api.fetchCableEndpointContext).mockResolvedValueOnce(currentContext);
    await expect(runGvlStage4(opts)).rejects.toThrow('Test boundary');
    expect(save).toHaveBeenCalledTimes(2);
    for(const change of [{head:{...head,id:id(801)}},{current:{...current,modelVersionId:id(999)}},{head:null}]) {
      vi.mocked(api.fetchCableEndpointContext).mockResolvedValueOnce({...currentContext,...change} as api.CableEndpointContext);
      await expect(runGvlStage4(opts)).rejects.toThrow('historical');
      expect(save).toHaveBeenCalledTimes(2);
    }
    localStorage.clear();
    vi.mocked(api.fetchCableEndpointContext).mockResolvedValueOnce({...currentContext, registryRevision:'2738'});
    await expect(runGvlStage4(opts)).rejects.toThrow('location registry changed');
    expect(save).toHaveBeenCalledTimes(2);
  });
});
