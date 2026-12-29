// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { pilotOperation } from './operations.js';
import { pageContract } from './repository.js';

const sheet = '/api/projects/12345678-0000-4000-8000-0123456789ab/cables';

describe('pilot operation boundary', () => {
  it.each([
    ['GET', '/', 'page'],
    ['HEAD', '/assets/index-Bc_2.js', 'asset'],
    ['GET', '/assets/index-xyz.css', 'asset'],
    ['GET', '/api/auth/session', 'session'],
    ['POST', '/api/auth/logout', 'sign-out'],
    ['GET', sheet, 'cables.read'],
  ])('%s %s is shared by both modes', (method, path, operation) => {
    for (const mode of ['entra', 'local-test'] as const) {
      expect(pilotOperation(mode, method, path)).toBe(operation);
    }
  });
  it.each([
    ['GET', '/api/auth/entra', 'sign-in', 'unknown'],
    ['POST', '/api/auth/callback', 'callback', 'unknown'],
    ['POST', '/api/auth/login', 'unknown', 'local-sign-in'],
  ])('%s %s requires the intended mode', (method, path, corporate, local) => {
    expect(pilotOperation('entra', method, path)).toBe(corporate);
    expect(pilotOperation('local-test', method, path)).toBe(local);
  });
  it.each([
    ['GET', '/assets/index.js.map'],
    ['GET', '/assets/sub/app.js'],
    ['POST', '/'],
    ['HEAD', sheet],
    ['GET', sheet + '/'],
    ['GET', sheet + '/export'],
    ['GET', sheet.toUpperCase()],
    ['GET', sheet.replace('cables', '%63ables')],
    ['GET', '/api/projects/invalid/cables'],
    ['POST', sheet],
    ['OPTIONS', sheet],
    ['GET', '/api/auth/logout'],
    ['GET', '/api/auth/callback'],
    ['POST', '/api/auth/entra'],
    ['GET', '/api/future-feature'],
  ])('does not expose %s %s', (method, path) => {
    for (const mode of ['entra', 'local-test'] as const)
      expect(pilotOperation(mode, method, path)).toBe('unknown');
  });
});

describe('pilot response contract', () => {
  const contract = pageContract(['cableId', 'tag']);
  const page = { projectNumber: 'P', total: 1, cables: [{ cableId: 42, tag: null }] };
  it('accepts only configured columns', () => {
    expect(contract.parse(page)).toEqual(page);
    expect(pageContract(['cableId']).safeParse(page).success).toBe(false);
  });
  it.each([
    { customer: 'hidden' },
    { total: -1 },
    { cables: [{ cableId: 42 }] },
    { cables: [{ cableId: 42, tag: { value: 'unexpected' } }] },
    { cables: [{ cableId: 42, tag: null, revision: '00' }] },
    { cables: Array(26).fill(page.cables[0]) },
  ])('rejects unexpected data %#', (overrides) => {
    expect(contract.safeParse({ ...page, ...overrides }).success).toBe(false);
  });
});
