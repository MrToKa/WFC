import { describe, expect, it } from 'vitest';
import { PATHFINDER_CALCULATION_AUTHORITY_MS } from './pathfinderCalculationAuthority.js';
import { locationImpactCalculationSchema, locationImpactItemSchema, locationImpactPageQuerySchema, locationImpactRecordSchema, locationImpactSummarySchema } from './pathfinderLocationImpacts.js';
const id = (n: number) => `f3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const current = { modelVersionId: id(2), selectionRevision: '1', contentFingerprint: 'a'.repeat(64), aggregateId: id(3), artifactId: id(4), captureFrameId: id(5), projectionSha256: 'b'.repeat(64), geometryRevision: '2', traceId: id(6) };
const record = () => ({ schemaVersion: 'wfc.pf.location-impact-record.v1', id: id(10), projectId: id(1), actorId: id(7), actorAdminRevision: '0', loginId: id(8),
  loginExpiresAt: '2026-10-20T23:00:00.000Z', authorityExpiresAt: '2026-10-20T22:30:00.000Z', installationEpoch: id(9), idempotencyKey: id(11), commandSha256: 'c'.repeat(64),
  locationId: id(12), bindingId: id(13), bindingContentSha256: 'd'.repeat(64), observedRegistryRevision: '12', current,
  calculation: { preferences: { secondaryDistanceMeters: 2, preferVerticalApproach: true }, timeoutMilliseconds: 60000 }, eligibleCableIds: [id(20), id(21)],
  excludedMvCableIds: [id(22)], blockedCategoryCableIds: [id(23)], createdAt: '2026-10-20T22:00:00.000Z', contentSha256: 'e'.repeat(64) });
const item = () => ({ schemaVersion: 'wfc.pf.location-impact-item.v1', projectId: id(1), impactId: id(10), cableId: id(20), generation: '1', cableWriteRevision: '9007199254740993',
  fromLogicalKey: 'EQUIPMENT', toLogicalKey: 'OTHER', category: 'LV', eligible: true, contentSha256: 'f'.repeat(64) });
const barrierIntent=(drillThroughWalls=false)=>{const scope={projectId:id(1),modelVersionId:current.modelVersionId,contentFingerprint:current.contentFingerprint,selectionRevision:current.selectionRevision,captureFrameId:current.captureFrameId,captureFrameSha256:'b'.repeat(64),coordinateFrame:'canonical-world-metres' as const};return{schemaVersion:'wfc.pf.barrier-admission-intent.v1' as const,scope,expectedRegistryRevision:'4',expectedSnapshot:{snapshotId:id(14),scope,registryRevision:'4',contentSha256:'c'.repeat(64),mode:'explicit-empty' as const},drillThroughWalls};};
describe('scoped impact contracts', () => {
  it.each([null, '', 'Custom MTO'])('allows new eligible impact items with MTO %j and preserves historical blocked items', category => {
    for (const eligible of [true, false]) {
      const input = { ...item(), category, eligible }; expect(locationImpactItemSchema.parse(input)).toEqual(input);
    }
    expect(locationImpactItemSchema.safeParse({ ...item(), category: 'MV', eligible: true }).success).toBe(false);
    expect(locationImpactItemSchema.safeParse({ ...item(), category: 'LV', eligible: false }).success).toBe(false);
  });
  it('keeps v1/v2 historical authority unchanged and requires exact explicit v3 automatic policy or null',()=>{
    const legacy=record(),policy={schemaVersion:'wfc.pf.automatic-pair-policy.v1',mode:'when-both-empty-or-unchanged-automatic'};
    const v2={...legacy,schemaVersion:'wfc.pf.location-impact-record.v2',originCableId:id(21)},v3={...v2,schemaVersion:'wfc.pf.location-impact-record.v3',automaticPairPolicy:policy};
    expect(locationImpactRecordSchema.parse(v3)).toEqual(v3);
    expect(locationImpactRecordSchema.parse({...v3,automaticPairPolicy:null})).toEqual({...v3,automaticPairPolicy:null});
    for(const old of [legacy,v2]){
      expect(locationImpactRecordSchema.parse(old)).toEqual(old);
      expect(locationImpactRecordSchema.safeParse({...old,automaticPairPolicy:policy}).success).toBe(false);
    }
    for(const automaticPairPolicy of [undefined,{}, {...policy,extra:true}, {...policy,mode:'always'}])
      expect(locationImpactRecordSchema.safeParse({...v3,automaticPairPolicy}).success).toBe(false);
    expect(locationImpactRecordSchema.safeParse({...v3,originCableId:id(22)}).success).toBe(false);
  });
  it('keeps v1 bytes unchanged and binds a v2 priority origin to the exact eligible shared scope',()=>{
    const legacy=record(),priority={...legacy,schemaVersion:'wfc.pf.location-impact-record.v2',originCableId:id(21)};
    expect(locationImpactRecordSchema.parse(legacy)).toEqual(legacy);
    expect(locationImpactRecordSchema.parse(priority)).toEqual(priority);
    expect(locationImpactRecordSchema.safeParse({...legacy,originCableId:id(21)}).success).toBe(false);
    expect(locationImpactRecordSchema.safeParse({...priority,originCableId:id(22)}).success).toBe(false);
    expect(locationImpactRecordSchema.safeParse({...priority,originCableId:id(99)}).success).toBe(false);
    const {originCableId:_origin,...missing}=priority;expect(locationImpactRecordSchema.safeParse(missing).success).toBe(false);
  });
  it.each([false,true])('retains exact scoped preferences and explicit drilling choice without changing historical absence (drill=%s)',drillThroughWalls=>{
    const legacy=record(),barrierRouting=barrierIntent(drillThroughWalls),calculation={...legacy.calculation,preferences:{...legacy.calculation.preferences,barrierRouting}};
    expect(locationImpactCalculationSchema.parse(legacy.calculation).preferences).not.toHaveProperty('barrierRouting');
    expect(locationImpactRecordSchema.parse({...legacy,calculation}).calculation?.preferences.barrierRouting).toEqual(barrierRouting);
  });
  it('refuses impact intent whose project/model/selection/frame differs from its frozen endpoint scope',()=>{
    const r=record(),intent=barrierIntent();
    for(const patch of [{projectId:id(99)},{modelVersionId:id(99)},{selectionRevision:'99'},{contentFingerprint:'f'.repeat(64)},{captureFrameId:id(99)}]){
      const scope={...intent.scope,...patch},barrierRouting={...intent,scope,expectedSnapshot:{...intent.expectedSnapshot,scope}};
      expect(locationImpactRecordSchema.safeParse({...r,calculation:{...r.calculation,preferences:{...r.calculation.preferences,barrierRouting}}}).success).toBe(false);
    }
    expect(locationImpactCalculationSchema.safeParse({...r.calculation,preferences:{...r.calculation.preferences,barrierRouting:null}}).success).toBe(false);
  });
  it('requires explicit finite preferences and timeout, never supplies defaults', () => { expect(locationImpactCalculationSchema.safeParse({}).success).toBe(false); expect(locationImpactCalculationSchema.safeParse(record().calculation).success).toBe(true); });
  it.each([{ preferences: { secondaryDistanceMeters: NaN, preferVerticalApproach: true }, timeoutMilliseconds: 60000 }, { preferences: { secondaryDistanceMeters: 2, preferVerticalApproach: true }, timeoutMilliseconds: 0 }])('refuses invalid config %j', value => expect(locationImpactCalculationSchema.safeParse(value).success).toBe(false));
  it('retains disjoint eligible/MV/unknown groups and missing configuration as explicit null', () => { expect(locationImpactRecordSchema.safeParse(record()).success).toBe(true); expect(locationImpactRecordSchema.safeParse({ ...record(), calculation: null }).success).toBe(true); });
  it.each(['duplicate', 'order', 'expiry'] as const)('refuses inconsistent scope %s', kind => {
    const r = record(); if (kind === 'duplicate') r.excludedMvCableIds = [id(20)]; if (kind === 'order') r.eligibleCableIds.reverse();
    if (kind === 'expiry') r.authorityExpiresAt = '2026-10-21T00:00:00.000Z';
    expect(locationImpactRecordSchema.safeParse(r).success).toBe(false);
  });
  it('accepts an assignment for 48 hours and rejects one millisecond more even under a longer login', () => {
    const r = record(), at = (delta: number) => new Date(Date.parse(r.createdAt) + delta).toISOString();
    r.loginExpiresAt = at(PATHFINDER_CALCULATION_AUTHORITY_MS + 1000);
    r.authorityExpiresAt = at(PATHFINDER_CALCULATION_AUTHORITY_MS);
    expect(locationImpactRecordSchema.parse(r).authorityExpiresAt).toBe(r.authorityExpiresAt);
    expect(locationImpactRecordSchema.safeParse({ ...r, authorityExpiresAt: at(PATHFINDER_CALCULATION_AUTHORITY_MS + 1) }).success).toBe(false);
  });
  it('does not re-NFC normalize already produced uppercase Greek keys', () => {
    const fromLogicalKey = 'ΐ'.normalize('NFC').trim().toUpperCase(); expect(fromLogicalKey.normalize('NFC')).not.toBe(fromLogicalKey);
    expect(locationImpactItemSchema.safeParse({ ...item(), fromLogicalKey }).success).toBe(true);
  });
  it.each(['MV', null, 'Unknown', 'Instrumentation'])('requires exact eligibility for category %s', category => {
    expect(locationImpactItemSchema.safeParse({ ...item(), category, eligible: category === 'Instrumentation' }).success).toBe(category !== 'MV');
  });
  it('preserves large CAS and target generations as decimal strings and rejects generation0', () => { expect(locationImpactItemSchema.parse(item()).cableWriteRevision).toBe('9007199254740993'); expect(locationImpactItemSchema.safeParse({ ...item(), generation: '0' }).success).toBe(false); });
  it('bounds rediscovery pages without loading full project state', () => { expect(locationImpactPageQuerySchema.parse({})).toEqual({ limit: 25 }); for (const limit of [0, 101]) expect(locationImpactPageQuerySchema.safeParse({ limit }).success).toBe(false); });
  it('summary cannot change the declared model scope or fabricate an ETA field', () => {
    const r = record(), summary = { id: r.id, projectId: r.projectId, actorId: r.actorId, modelVersionId: current.modelVersionId, selectionRevision: current.selectionRevision,
      contentFingerprint: current.contentFingerprint, current, calculation: r.calculation, status: 'queued', reasonCodes: [], eligibleCables: 2, excludedMvCables: 1,
      blockedCategoryCables: 1, currentTargetCables: 2, completed: 0, total: 2, readyCables: 2, blockedCables: 0, jobId: id(30), createdAt: r.createdAt,
      updatedAt: r.createdAt, admittedAt: r.createdAt, authorityExpiresAt: r.authorityExpiresAt, currentAuthority: true, elapsedMilliseconds: 0, admissionElapsedMilliseconds: 0 };
    expect(locationImpactSummarySchema.safeParse(summary).success).toBe(true); expect(locationImpactSummarySchema.safeParse({ ...summary, current: { ...current, selectionRevision: '2' } }).success).toBe(false);
    expect(locationImpactSummarySchema.safeParse({ ...summary, eta: 10 }).success).toBe(false);
  });
});
