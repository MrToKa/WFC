// @vitest-environment node
import type { Request, Response } from 'express';
import { it, expect, vi } from 'vitest';
import { projectOverview } from './projectOverview.js';
import { rememberMeasurements, trayCounts } from '../services/trayOverview.js';
import { emptyRoutingControl } from '../../shared/cableRoutingControl.js';

const db = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { connect: async () => db } }));
vi.mock('../pathfinder/cableRoutingControlRepository.js', () => ({
  readCableRoutingViews: async () =>
    new Map([
      [
        '500',
        {
          routingControl: { ...emptyRoutingControl(), executionLocked: true },
          autoRoutingStatus: 'stale',
        },
      ],
    ]),
}));
const revisions = {
  catalogRevision: '1',
  drawingPolicyRevision: '2',
  drawingInputRevision: '9007199254740993',
};
const projectId = 'project';
function response() {
  return { setHeader: vi.fn(), json: vi.fn(), status: vi.fn().mockReturnThis() };
}
it('counts all verified cable pages in the project snapshot, including overlapping flags', async () => {
  const page = Array.from({ length: 500 }, (_, i) => ({
    id: String(i),
    routing: 'T',
    fromLocation: 'A',
    toLocation: 'B',
  }));
  db.query
    .mockReset()
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({
      rows: [{ ...revisions, trays: 5, status: 'Prepared', version: '14' }],
    })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: page })
    .mockResolvedValueOnce({
      rows: [
        { ...page[0], id: '500' },
        { ...page[0], id: '501', routing: '-', fromLocation: ' ' },
      ],
    })
    .mockResolvedValueOnce({});
  const res = response();
  await projectOverview(
    { params: { projectId } } as unknown as Request,
    res as unknown as Response,
  );
  expect(db.query.mock.calls.map((call) => call[1])).toEqual([
    undefined,
    [projectId],
    [projectId],
    [projectId, null],
    [projectId, '499'],
    undefined,
  ]);
  expect(db.query.mock.calls[0][0]).toContain('READ ONLY');
  expect(db.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      cables: { all: 502, routed: 501, unrouted: 1, missing: 1, review: 2, protected: 501 },
      trays: { trays: 5, below: null, over: null, measured: 0, measuredAt: null },
      network: { status: 'Prepared', version: '14' },
    }),
  );
  expect(db.release).toHaveBeenCalled();
});
it('rolls back without issuing more queries for a missing project', async () => {
  db.query
    .mockReset()
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({});
  const res = response();
  await projectOverview(
    { params: { projectId } } as unknown as Request,
    res as unknown as Response,
  );
  expect(db.query.mock.calls[2]).toEqual(['ROLLBACK']);
  expect(res.status).toHaveBeenCalledWith(404);
});
it('reports only measured trays and invalidates on project, count or revision changes', () => {
  const id = 'measured';
  const metrics = {
    project: { id, cableLayout: { minFreeSpacePercent: 20, maxFreeSpacePercent: 60 } },
    trays: ['a', 'b', 'c', 'd'].map((id) => ({ id, widthMm: 100, heightMm: 50 })),
    freeSpaceByTrayId: { a: -1, b: 19, c: 20, d: null },
    provenance: [],
    revisions,
  };
  rememberMeasurements(metrics);
  expect(trayCounts(id, 4, revisions)).toMatchObject({ measured: 3, below: 1, over: 1 });
  expect(trayCounts(id, 3, revisions).below).toBeNull();
  expect(trayCounts('elsewhere', 4, revisions).over).toBeNull();
  for (const field of Object.keys(revisions)) {
    expect(trayCounts(id, 4, { ...revisions, [field]: '9007199254740992' }).below).toBeNull();
  }
  rememberMeasurements({
    ...metrics,
    freeSpaceByTrayId: { a: 30, b: 20, c: 45, d: null },
  });
  expect(trayCounts(id, 4, revisions)).toMatchObject({ measured: 3, below: 0, over: 0 });
});
