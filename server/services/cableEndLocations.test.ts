import { expect, it } from 'vitest';
import { modelLocationMatchFixture } from '../pathfinder/modelLocationMatchFixtures.js';
import { endpointBindingHash } from '../pathfinder/endpointBindingRepository.js';
import { classifyLocation } from './cableEndLocations.js';
it('distinguishes an automatic confirmed point from a human confirmation and rejects stale evidence', async () => {
  const f = await modelLocationMatchFixture();
  await f.repo.assign(f.projectId, f.who, f.command());
  const location_id = f.resolved(f.context.names[0]);
  const record = f.state.bindings.get(f.state.heads.get(location_id)!)!;
  const model = { id: record.modelVersionId, fingerprint: f.context.current.contentFingerprint };
  const head = {
    location_id,
    revision: record.locationRevision,
    record,
    binding_id: record.id,
    actor: 'Reviewer',
    record_sha256: record.contentSha256,
    legacy: false,
    proposal: false,
  };
  expect(classifyLocation(f.projectId, model, head)).toMatchObject({
    status: 'Recognized',
    reason: expect.stringContaining('approximate'),
  });
  const {
    contentSha256: _sha,
    autoMatchEvidence: _ev,
    ...body
  } = { ...record, derivation: 'manual-world-point' as const };
  const hash = endpointBindingHash(body);
  const manual = { ...head, record: { ...body, contentSha256: hash }, record_sha256: hash };
  expect(classifyLocation(f.projectId, model, manual)).toMatchObject({
    status: 'Verified',
    actor: 'Reviewer',
    at: record.confirmedAt,
  });
  for (const stale of [
    { ...manual, revision: '999' },
    { ...manual, record_sha256: 'bad' },
    { ...manual, binding_id: null, legacy: true },
  ]) {
    expect(classifyLocation(f.projectId, model, stale)?.status).toBe('Needs review');
  }
  expect(classifyLocation(f.projectId, { ...model, id: 'new' }, head)?.status).toBe('Needs review');
});
