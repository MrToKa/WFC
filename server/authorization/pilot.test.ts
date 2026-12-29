// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parsePilot, permitsPilot } from './pilot.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const user = '00000000-0000-4000-8000-0000000000ab';
const fixture = {
  authentication: { mode: 'local-test' },
  projectId,
  userIds: [user],
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
  fields: ['cableId', 'tag'],
};
const config = parsePilot(JSON.stringify(fixture));
describe('pilot scope', () => {
  it.each([undefined, '', '{}', 'null', '[false]', 'not-json'])(
    'rejects missing or invalid settings %s',
    (value) => {
      expect(() => parsePilot(value)).toThrow('WFC_CABLE_PILOT');
    },
  );
  it.each([
    { projectId: 'bad' },
    { projectId: [projectId] },
    { userIds: [] },
    { userIds: [user, user.toUpperCase()] },
    { userIds: ['*'] },
    { startsAt: fixture.endsAt },
    { endsAt: fixture.startsAt },
    { endsAt: 'tomorrow' },
    { fields: [] },
    { fields: ['tag'] },
    { fields: ['cableId', 'remarks'] },
    { fields: ['cableId', 'tag', 'tag'] },
    { fields: ['cableId', '__proto__'] },
    { allowExport: true },
  ])('rejects a malformed policy %j', (change) => {
    expect(() => parsePilot(JSON.stringify({ ...fixture, ...change }))).toThrow('WFC_CABLE_PILOT');
  });
  it('only admits the named user and project during the UTC interval', () => {
    expect(permitsPilot(config, user, projectId, config.startsAt - 1)).toBe(false);
    expect(permitsPilot(config, user, projectId, config.startsAt)).toBe(true);
    expect(permitsPilot(config, user, projectId, config.endsAt)).toBe(false);
    expect(permitsPilot(config, projectId, projectId, config.startsAt)).toBe(false);
    expect(permitsPilot(config, user, user, config.startsAt)).toBe(false);
  });
  it('includes endpoints only by explicit selection', () => {
    expect(config.fields).toEqual(['cableId', 'tag']);
    const fields = ['cableId', 'fromLocation', 'toLocation'];
    expect(parsePilot(JSON.stringify({ ...fixture, fields })).fields).toEqual(fields);
  });
});
