// @vitest-environment node
import express from 'express';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cadRouteGroupInputSchema, cadRouteGroupUpdateSchema } from '../../shared/cadRouteGroups.js';
import { cadRouteGroupsRouter } from './routeGroupsRoutes.js';

const mocks = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), release: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { connect: mocks.connect } }));
vi.mock('../middleware.js', () => ({ requireProjectEdit: (req: express.Request,res: express.Response,next: express.NextFunction) => {
  if (req.header('x-test-edit') === 'yes') next(); else res.status(403).json({ code: 'EDIT_REQUIRED' });
}, requireAdmin: (_req: express.Request,_res: express.Response,next: express.NextFunction) => next() }));
const projectId = '00000000-0000-4000-8000-000000000001';
const designId = '00000000-0000-4000-8000-000000000002';
const instanceId = '00000000-0000-4000-8000-000000000003';
const groupId = '00000000-0000-4000-8000-000000000004';
const body = { name: 'New route', tag: 'r-101', color: '#aabbcc', purpose: 'LV cable tray', instanceIds: [instanceId] };
const route = { id: groupId, ...body,tag: 'R-101',color: '#AABBCC',revision: 1,status: 'draft',projectTrayId: null };
let server: Server | undefined;
const start = async () => {
  const app = express();
  app.use(express.json());
  app.use('/projects/:projectId/cad',cadRouteGroupsRouter);
  app.use((_error: unknown,_req: express.Request,res: express.Response,_next: express.NextFunction) => { res.status(500).json({ code: 'TEST_FAILURE' }); });
  server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve => server!.once('listening',resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  return `http://127.0.0.1:${address.port}/projects/${projectId}/cad/designs/${designId}/routes`;
};
const mutate = (base: string, method: string, payload: unknown, suffix = '') => fetch(base + suffix, {
  method,headers: { 'Content-Type': 'application/json','x-test-edit': 'yes' },body: JSON.stringify(payload),
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({ query: mocks.query,release: mocks.release });
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT d.id')) return { rows: [{ id: designId }] };
    if (sql.startsWith('SELECT id FROM cad_design_instances')) return { rows: [{ id: instanceId }] };
    if (sql.startsWith('SELECT revision,status')) return { rows: [{ revision: 1,status: 'draft',project_tray_id: null }] };
    if (sql.startsWith('UPDATE cad_route_groups') || sql.startsWith('DELETE FROM cad_route_groups')) return { rows: [{ id: groupId }] };
    if (sql.startsWith('SELECT g.id')) return { rows: [route] };
    return { rows: [] };
  });
});
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>((resolve,reject) => server!.close(error => error ? reject(error) : resolve())); server = undefined; }
});
const normalQuery = async (sql: string) => {
  if (sql.startsWith('SELECT d.id')) return { rows: [{ id: designId }] };
  return { rows: [] };
};
const configurePublished = (instanceIds = [instanceId],identity = {name:route.name,tag:route.tag}) => {
  let saved = { ...route,...identity,status: 'published',projectTrayId: projectId,instanceIds };
  const fallback = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql: string,values?: unknown[]) => {
    if (sql.startsWith('SELECT revision,status')) return {rows:[{revision:saved.revision,status:'published',project_tray_id:projectId}]};
    if (sql.startsWith('SELECT g.id')) return {rows:[saved]};
    if (sql.startsWith('UPDATE cad_route_groups SET color=')) {
      saved = {...saved,color: values![4] as string,revision:saved.revision+1};
      return {rows:[{id:groupId}]};
    }
    return fallback(sql,values);
  });
};
describe('published route revision drafts', () => {
  const revisionId = '00000000-0000-4000-8000-000000000006';
  const cloneId = '00000000-0000-4000-8000-000000000007';

  it('clones a published route under the design lock and resumes it on retry', async () => {
    let draft = { ...route,id:revisionId,revisionOfRouteId:groupId,revisionOfRouteName:route.name,revisionInstanceIds:[cloneId],instanceIds:[cloneId] };
    let created = false;
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT revision,status')) return { rows:[{revision:2,status:'published'}] };
      if (sql.startsWith('SELECT id FROM cad_route_groups')) return { rows:created ? [{id:draft.id}] : [] };
      if (sql.startsWith('INSERT INTO cad_route_groups')) {
        draft = {...draft,id:values![3] as string,name:values![4] as string,tag:values![4] as string};
        created = true;
      }
      if (sql.startsWith('SELECT g.id')) return { rows: [draft] };
      return fallback(sql,values);
    });
    const base = await start();
    const path = `/${groupId}/revision`;
    const response = await mutate(base,'POST',{expectedRevision:2},path);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({route:draft});
    // The browser may still have the published revision from before network regeneration.
    const retry = await mutate(base,'POST',{expectedRevision:1},path);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({route:draft});
    const queries = mocks.query.mock.calls.map(([sql]) => sql as string);
    expect(queries.filter(sql => sql.startsWith('INSERT INTO cad_route_groups'))).toHaveLength(1);
    expect(queries.some(sql => sql.startsWith('INSERT INTO cad_design_connections'))).toBe(true);
    expect(queries.some(sql => sql.startsWith('INSERT INTO cad_route_transition_links'))).toBe(true);
    expect(queries.some(sql => sql.startsWith('UPDATE cad_route_groups'))).toBe(false);
    expect(queries.filter(sql => sql === 'COMMIT')).toHaveLength(2);
  });

  it('saves an existing revision draft without reading or updating its published parent, Trays, or network', async () => {
    const saved = {...route,id:revisionId,revision:8,name:'CAD-REV-1',tag:'CAD-REV-1',
      revisionOfRouteId:groupId,revisionBaseNumber:18,instanceIds:[cloneId]};
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT revision,status')) {
        expect(values?.[2]).toBe(revisionId);
        return { rows:[{...saved,revision_of_route_id:groupId}] };
      }
      if (sql.startsWith('SELECT id FROM cad_design_instances')) return { rows:[{id:cloneId}] };
      if (sql.startsWith('SELECT g.id')) return { rows:[{...saved,color:'#123456',revision:9}] };
      return fallback(sql,values);
    });
    const base = await start();
    const update = {name:saved.name,tag:saved.tag,purpose:saved.purpose,color:'#123456',instanceIds:[cloneId]};
    const stale = await mutate(base,'PATCH',{...update,expectedRevision:7},`/${revisionId}`);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({code:'STALE_CAD_ROUTE'});
    const response = await mutate(base,'PATCH',{...update,expectedRevision:8},`/${revisionId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({route:{id:revisionId,revision:9,color:'#123456',revisionBaseNumber:18}});
    const queries = mocks.query.mock.calls.filter(([sql]) => !sql.startsWith('SELECT g.id'));
    expect(queries.some(([sql]) => /network|cad_route_tray_exports|revision_base_number|publication/i.test(sql))).toBe(false);
    expect(queries.filter(([sql]) => sql.startsWith('UPDATE cad_route_groups')).map(([,values]) => values[2])).toEqual([revisionId]);
  });

  it('refuses to create a new draft when the published route revision is stale', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) =>
      sql.startsWith('SELECT revision,status') ? { rows:[{revision:20,status:'published'}] } : fallback(sql,values));
    const base = await start();
    const response = await mutate(base,'POST',{expectedRevision:18},`/${groupId}/revision`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({code:'STALE_CAD_ROUTE'});
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  });

  it('leaves a published route with external physical mates untouched', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT revision,status')) return { rows:[{revision:2,status:'published'}] };
      if (sql.startsWith('WITH members AS')) return { rows:[{exists:1}] };
      return fallback(sql,values);
    });
    const base = await start();
    const response = await mutate(base,'POST',{expectedRevision:2},`/${groupId}/revision`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({code:'CAD_ROUTE_REVISION_EXTERNAL_MATES'});
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });

  it('leaves a published route with explicit network attachments untouched', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT revision,status')) return { rows:[{revision:2,status:'published',publication:{attachments:[{}]}}] };
      return fallback(sql,values);
    });
    const base = await start();
    const response = await mutate(base,'POST',{expectedRevision:2},`/${groupId}/revision`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({code:'CAD_ROUTE_REVISION_ATTACHMENTS'});
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  });

  it('discards only the revision group and the instances it cloned', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT revision FROM cad_route_groups')) return { rows:[{revision:3}] };
      if (sql.startsWith('SELECT instance_id FROM cad_route_revision_instances')) return { rows:[{instance_id:cloneId}] };
      return fallback(sql,values);
    });
    const base = await start();
    const stale = await mutate(base,'DELETE',{expectedRevision:2},`/${revisionId}/revision`);
    expect(stale.status).toBe(409);
    const response = await mutate(base,'DELETE',{expectedRevision:3},`/${revisionId}/revision`);
    expect(response.status).toBe(204);
    const writes = mocks.query.mock.calls.filter(([sql]) => sql.startsWith('DELETE'));
    expect(writes.map(([, values]) => values)).toEqual([[projectId,designId,revisionId],[projectId,designId,[cloneId]]]);
  });
});
describe('atomic section assignment', () => {
  const sourceId = '00000000-0000-4000-8000-000000000010';
  const targetMemberId = '00000000-0000-4000-8000-000000000011';
  const assignment = { instanceId,expectedRevision:1,sourceRouteId:sourceId,expectedSourceRevision:3 };
  function setupTransfer(options: { sourceStatus?: string; targetStatus?: string; failInsert?: boolean; targetCount?: number; free?: boolean } = {}) {
    let routes = [
      {...route,instanceIds: Array.from({length: options.targetCount ?? 1},(_,index) => index === 0 ? targetMemberId : `member-${index}`),status:options.targetStatus ?? 'draft'},
      {...route,id:sourceId,name:'SOURCE',tag:'SOURCE',revision:3,instanceIds:options.free ? [] : [instanceId],status:options.sourceStatus ?? 'draft'},
    ];
    let snapshot = structuredClone(routes);
    mocks.query.mockImplementation(async (sql: string,values?: unknown[]) => {
      if (sql === 'BEGIN') snapshot = structuredClone(routes);
      if (sql === 'ROLLBACK') routes = structuredClone(snapshot);
      if (sql.startsWith('SELECT d.id')) return { rows: [{id:designId}] };
      if (sql.startsWith('SELECT g.id')) return { rows: routes.filter(row => row.id === values?.[2]).map(row => structuredClone(row)) };
      if (sql.startsWith('SELECT id FROM cad_design_instances')) return {rows:[{id:instanceId}]};
      if (sql.startsWith('SELECT route_group_id')) {
        const source = routes.find(row => row.instanceIds.includes(instanceId));
        return { rows: source ? [{routeGroupId:source.id}] : [] };
      }
      if (sql.startsWith('DELETE FROM cad_route_group_members')) {
        const source = routes.find(row => row.id === values?.[2])!;
        source.instanceIds = source.instanceIds.filter(id => id !== values?.[3]);
      }
      if (sql.startsWith('INSERT INTO cad_route_group_members')) {
        if (options.failInsert || routes.some(row => row.instanceIds.includes(instanceId)))
          throw Object.assign(new Error('Membership conflict'),{code:'23505'});
        routes.find(row => row.id === values?.[2])!.instanceIds.push(instanceId);
      }
      if (sql.startsWith('UPDATE cad_route_groups SET revision=')) {
        const current = routes.find(row => row.id === values?.[2]);
        if (!current || current.revision !== values?.[3] || current.status !== 'draft') return {rows:[]};
        current.revision++;
        return {rows:[{id:current.id}]};
      }
      return {rows:[]};
    });
    return () => structuredClone(routes);
  }
  it('moves the sole source section in one commit while preserving geometry and retaining the empty source', async () => {
    const read = setupTransfer();
    const base = await start();
    const response = await mutate(base,'POST',assignment,`/${groupId}/sections`);
    expect(response.status).toBe(200);
    const [target,source] = read();
    expect(source).toMatchObject({id:sourceId,revision:4,instanceIds:[],status:'draft'});
    expect(target).toMatchObject({revision:2,instanceIds:[targetMemberId,instanceId]});
    expect(await response.json()).toEqual({route:target});
    expect(read().flatMap(row => row.instanceIds).filter(id => id === instanceId)).toHaveLength(1);
    const queries = mocks.query.mock.calls.map(([sql]) => sql as string);
    expect(queries.findIndex(sql => sql.startsWith('DELETE FROM cad_route_group_members')))
      .toBeLessThan(queries.findIndex(sql => sql.startsWith('INSERT INTO cad_route_group_members')));
    expect(queries.at(-1)).toBe('COMMIT');
    expect(queries.some(sql => /(?:UPDATE|DELETE FROM) cad_design_instances|cad_design_connections|DELETE FROM cad_route_groups/.test(sql))).toBe(false);
    // A stale retry cannot put the same instance in both routes or change revisions.
    const repeated = await mutate(base,'POST',assignment,`/${groupId}/sections`);
    expect(repeated.status).toBe(409);
    expect(read()).toEqual([target,source]);
  });
  it('assigns an unowned section only when the caller also observed it as unowned', async () => {
    const read = setupTransfer({free:true});
    const base = await start();
    const response = await mutate(base,'POST',{instanceId,expectedRevision:1,sourceRouteId:null},`/${groupId}/sections`);
    expect(response.status).toBe(200);
    expect(read()[0].instanceIds).toEqual([targetMemberId,instanceId]);
    expect(read()[1].revision).toBe(3);
  });
  it.each([
    [{...assignment,expectedRevision:2},'STALE_CAD_ROUTE'],
    [{...assignment,expectedSourceRevision:2},'STALE_CAD_SOURCE_ROUTE'],
    [{instanceId,expectedRevision:1,sourceRouteId:null},'STALE_CAD_SECTION_ASSIGNMENT'],
  ])('refuses stale observations without changing either route: %j', async (input,code) => {
    const read = setupTransfer(), before = read();
    const base = await start();
    const response = await mutate(base,'POST',input,`/${groupId}/sections`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code});
    expect(read()).toEqual(before);
    expect(mocks.query.mock.calls.some(([sql]) => /^(?:UPDATE|DELETE|INSERT)/.test(sql))).toBe(false);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it.each([{sourceStatus:'published'},{targetStatus:'published'}])('refuses published membership changes %j', async options => {
    const read = setupTransfer(options), before = read();
    const base = await start();
    const response = await mutate(base,'POST',assignment,`/${groupId}/sections`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_PUBLISHED'});
    expect(read()).toEqual(before);
  });
  it('rolls the source removal and revision back when the target membership cannot be inserted', async () => {
    const read = setupTransfer({failInsert:true}), before = read();
    const base = await start();
    const response = await mutate(base,'POST',assignment,`/${groupId}/sections`);
    expect(response.status).toBe(409);
    expect(read()).toEqual(before);
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM cad_route_group_members'))).toBe(true);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rejects a full target before removing a source member', async () => {
    const read = setupTransfer({targetCount:200}), before = read();
    const base = await start();
    const response = await mutate(base,'POST',assignment,`/${groupId}/sections`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_MEMBER_LIMIT'});
    expect(read()).toEqual(before);
  });
  it('rejects incomplete or unexpected assignment details before opening a transaction', async () => {
    const base = await start();
    for (const invalid of [
      {...assignment,expectedSourceRevision:undefined},
      {...assignment,sourceRouteId:null},
      {...assignment,instanceId:'foreign'},
      {...assignment,expectedRevision:0},
      {...assignment,unexpected:true},
    ]) {
      expect((await mutate(base,'POST',invalid,`/${groupId}/sections`)).status).toBe(400);
    }
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});

describe('CAD route authoring contract', () => {
  it('uses one canonical uppercase route name without requiring a separate tag', () => {
    const { tag: _legacyTag,...nameOnly } = body;
    expect(cadRouteGroupInputSchema.parse({...nameOnly,name:'  bc182  '})).toEqual({
      ...nameOnly,name:'BC182',tag:'BC182',color:'#AABBCC',
    });
    expect(cadRouteGroupUpdateSchema.parse({...nameOnly,name:'bc182',expectedRevision:7}))
      .toMatchObject({name:'BC182',tag:'BC182',expectedRevision:7});
    for (const name of ['Descriptive route name','/BC182','SECONDARY','bc/182','bc:182','BC182?'])
      expect(cadRouteGroupInputSchema.safeParse({...nameOnly,name}).success).toBe(false);
    // Existing clients and groups retain their explicit legacy tag contract.
    expect(cadRouteGroupInputSchema.parse(body)).toMatchObject({name:'New route',tag:'R-101'});
  });
  it('normalizes tag and color while bounding distinct scoped members', () => {
    expect(cadRouteGroupInputSchema.parse(body)).toMatchObject({ tag: 'R-101',color: '#AABBCC' });
    for (const invalid of [
      { ...body,tag: '/R101' },{ ...body,tag: 'SECONDARY' },{ ...body,tag: 'With spaces' },
      { ...body,color: 'red' },{ ...body,purpose: '' },{ ...body,name: 'Bad\nname' },
      { ...body,instanceIds: [] },{ ...body,instanceIds: [instanceId,instanceId] },
      { ...body,instanceIds: Array.from({length:201},() => instanceId) },{ ...body,projectTrayId: projectId },
    ]) expect(cadRouteGroupInputSchema.safeParse(invalid).success).toBe(false);
  });
  it('allows scoped project readers to list while requiring edit authorization for writes', async () => {
    const base = await start();
    expect((await fetch(base)).status).toBe(200);
    expect((await fetch(base,{method: 'POST',headers: {'Content-Type':'application/json'},body: JSON.stringify(body)})).status).toBe(403);
    expect(mocks.connect).toHaveBeenCalledOnce();
  });
  it('validates project/design IDs before opening a transaction', async () => {
    const base = await start();
    const response = await mutate(base.replace(designId,'not-a-uuid'),'POST',body);
    expect(response.status).toBe(400);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
  it('lists scoped groups without caching and locks the active healthy proposed design', async () => {
    const listedDraft = {...route,exportedTrayId:'00000000-0000-4000-8000-000000000075'};
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT g.id')) return {rows:[listedDraft]};
      if (sql.startsWith('SELECT a.geometry_revision')) return {rows:[{revision:'9007199254740993'}]};
      return fallback(sql);
    });
    const base = await start();
    const response = await fetch(base,{headers:{'x-test-edit':'yes'}});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({routes:[listedDraft],networkRevision:'9007199254740993'});
    const network = mocks.query.mock.calls[3];
    expect(network[0]).toContain('a.model_version_id=d.model_version_id');
    expect(network[0]).toContain('a.id=p.current_aggregate_id');
    expect(network[1]).toEqual([projectId,designId]);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.query.mock.calls[0][0]).toBe('BEGIN');
    const lock = mocks.query.mock.calls[1];
    expect(lock[0]).toContain('FOR UPDATE OF d FOR SHARE OF s,v');
    expect(lock[0]).toContain("d.status='proposed'");
    expect(lock[0]).toContain("v.health='healthy'");
    expect(lock[1]).toEqual([projectId,designId]);
    const listQuery = mocks.query.mock.calls[2];
    expect(listQuery[0]).toContain('e.project_id=g.project_id AND e.design_id=g.design_id AND e.route_group_id=g.id');
    expect(listQuery[0]).toContain('e.tray_id AS "exportedTrayId"');
    expect(listQuery[0]).toContain('t.project_id=g.project_id AND t.id=coalesce(g.project_tray_id,e.tray_id)');
    expect(listQuery[1]).toEqual([projectId,designId]);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
});
describe('CAD route membership and transaction fencing', () => {
  it('creates a name-only route with identical canonical name and internal tag', async () => {
    const base = await start();
    const {tag: _legacyTag,...nameOnly} = body;
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql:string,values?:unknown[]) => sql.startsWith('SELECT g.id')
      ? {rows:[{...route,name:'BC182',tag:'BC182'}]} : fallback(sql,values));
    const response = await mutate(base,'POST',{...nameOnly,name:'bc182'});
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({route:{...route,name:'BC182',tag:'BC182'}});
    const insertion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO cad_route_groups'));
    expect(insertion?.[1].slice(3,5)).toEqual(['BC182','BC182']);
  });
  it('rejects a conflicting canonical name through the existing project tag uniqueness guard', async () => {
    const base = await start();
    const {tag: _legacyTag,...nameOnly} = body;
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql:string,values?:unknown[]) => {
      if (sql.startsWith('INSERT INTO cad_route_groups')) throw Object.assign(new Error('duplicate canonical route'),{code:'23505'});
      return fallback(sql,values);
    });
    const response = await mutate(base,'POST',{...nameOnly,name:'bc182'});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_TAG_OR_MEMBER_CONFLICT'});
    const insertion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO cad_route_groups'));
    expect(insertion?.[1].slice(3,5)).toEqual(['BC182','BC182']);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rejects a non-identifier name-only request before touching existing route data', async () => {
    const base = await start();
    const {tag: _legacyTag,...nameOnly} = body;
    const response = await mutate(base,'POST',nameOnly);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({code:'INVALID_CAD_ROUTE'});
    expect(mocks.connect).not.toHaveBeenCalled();
  });
  it('creates a normalized draft group and its members in one transaction', async () => {
    const base = await start();
    const response = await mutate(base,'POST',body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({route});
    const insertion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO cad_route_groups'));
    expect(insertion?.[1].slice(1,7)).toEqual([projectId,designId,'New route','R-101','#AABBCC','LV cable tray']);
    const member = mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO cad_route_group_members'));
    expect(member?.[1].slice(0,2)).toEqual([projectId,designId]);
    expect(member?.[1][3]).toEqual([instanceId]);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
    expect(mocks.release).toHaveBeenCalledOnce();
  });
  it('rejects foreign-project or foreign-design instances before writing any group', async () => {
    const base = await start();
    mocks.query.mockImplementation(normalQuery);
    const response = await mutate(base,'POST',body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_MEMBERS_NOT_IN_DESIGN'});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT'))).toBeUndefined();
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rejects an instance assigned to another group', async () => {
    const base = await start();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT instance_id FROM')) return {rows:[{instance_id:instanceId}]};
      if (sql.startsWith('SELECT id FROM cad_design_instances')) return {rows:[{id:instanceId}]};
      return normalQuery(sql);
    });
    const response = await mutate(base,'POST',body);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_INSTANCE_ALREADY_GROUPED'});
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rolls back when the design is no longer active, healthy or proposed', async () => {
    const base = await start();
    mocks.query.mockResolvedValue({rows:[]});
    const response = await mutate(base,'POST',body);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'INACTIVE_DESIGN'});
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('protects optimistic revision updates under the design lock', async () => {
    const base = await start();
    const response = await mutate(base,'PATCH',{...body,expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(200);
    const current = mocks.query.mock.calls.findIndex(([sql]) => sql.startsWith('SELECT revision,status'));
    expect(current).toBeGreaterThan(1);
    expect(mocks.query.mock.calls[current][0]).toContain('FOR UPDATE');
    const update = mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE cad_route_groups'));
    expect(update?.[0]).toContain('revision=$4');
    expect(update?.[1].slice(0,4)).toEqual([projectId,designId,groupId,1]);
  });
  it('preserves membership anchors and their cascading transition links when saving draft metadata', async () => {
    const base = await start();
    const response = await mutate(base,'PATCH',{
      ...body,name:'Updated display name',color:'#102030',purpose:'Updated purpose',expectedRevision:1,
    },`/${groupId}`);
    expect(response.status).toBe(200);
    // PostgreSQL must not DELETE then recreate retained memberships: even a
    // transactionally identical final set would have lost their transition FKs.
    const deletion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('DELETE FROM cad_route_group_members'));
    expect(deletion?.[0]).toContain('AND NOT (instance_id=ANY($4::uuid[]))');
    expect(deletion?.[1]).toEqual([projectId,designId,groupId,[instanceId]]);
    const insertion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO cad_route_group_members'));
    expect(insertion?.[0]).toContain('ON CONFLICT (route_group_id,instance_id) DO NOTHING');
    expect(insertion?.[1]).toEqual([projectId,designId,groupId,[instanceId]]);
    // The explicit conflict target must not mask a cross-group assignment race
    // on the separate UNIQUE(project_id,instance_id) ownership constraint.
    expect(insertion?.[0]).not.toMatch(/ON CONFLICT\s+DO NOTHING/);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it('rejects a stale revision before modifying metadata or membership', async () => {
    const base = await start();
    const response = await mutate(base,'PATCH',{...body,expectedRevision:2},`/${groupId}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'STALE_CAD_ROUTE'});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE') || sql.startsWith('DELETE'))).toBeUndefined();
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('allows published presentation recoloring without rewriting topology, publication or the project tray', async () => {
    const base = await start();
    const secondMember = '00000000-0000-4000-8000-000000000005';
    configurePublished([instanceId,secondMember]);
    const response = await mutate(base,'PATCH',{...body,color:'#102030',instanceIds:[secondMember,instanceId],expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({route:{...route,status:'published',projectTrayId:projectId,color:'#102030',revision:2,instanceIds:[instanceId,secondMember]}});
    const update = mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE cad_route_groups'));
    expect(update?.[0]).toContain("revision=$4 AND status='published'");
    expect(update?.[1]).toEqual([projectId,designId,groupId,1,'#102030']);
    expect(update?.[0]).not.toMatch(/SET (?:name|tag|purpose|publication|project_tray_id)/);
    expect(mocks.query.mock.calls.find(([sql]) => /(?:INSERT INTO|DELETE FROM) cad_route_group_members|UPDATE trays|UPDATE cad_route_groups SET (?:name|publication)/.test(sql))).toBeUndefined();
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it('recolors a canonical published route using its name alone', async () => {
    const base = await start();
    configurePublished([instanceId],{name:'BC182',tag:'BC182'});
    const {tag: _legacyTag,...nameOnly} = body;
    const response = await mutate(base,'PATCH',{...nameOnly,name:'bc182',color:'#102030',expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({route:{...route,name:'BC182',tag:'BC182',color:'#102030',revision:2,status:'published',projectTrayId:projectId}});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('DELETE FROM cad_route_group_members'))).toBeUndefined();
  });
  it.each([
    {name:'Renamed published route'},
    {tag:'R-OTHER'},
    {purpose:'Different purpose'},
    {instanceIds:['00000000-0000-4000-8000-000000000005']},
  ])('rejects published structural or identity edits %j', async change => {
    const base = await start();
    configurePublished();
    const response = await mutate(base,'PATCH',{...body,...change,color:'#102030',expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_PUBLISHED'});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE') || sql.startsWith('DELETE'))).toBeUndefined();
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rejects published color changes with a stale expected revision', async () => {
    const base = await start();
    configurePublished();
    const response = await mutate(base,'PATCH',{...body,color:'#102030',expectedRevision:2},`/${groupId}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'STALE_CAD_ROUTE'});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE'))).toBeUndefined();
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
  it('rejects deletion of published groups until withdrawal', async () => {
    const base = await start();
    configurePublished();
    const response = await mutate(base,'DELETE',{expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({code:'CAD_ROUTE_PUBLISHED'});
    expect(mocks.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE') || sql.startsWith('DELETE'))).toBeUndefined();
  });
  it('maps concurrent unique-tag/member and deadlock races to retryable conflicts', async () => {
    const base = await start();
    for (const [code,expected] of [['23505','CAD_ROUTE_TAG_OR_MEMBER_CONFLICT'],['40P01','CAD_DESIGN_CONFLICT'],['40001','CAD_DESIGN_CONFLICT']]) {
      mocks.query.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT d.id')) throw Object.assign(new Error('race'),{code});
        return {rows:[]};
      });
      const response = await mutate(base,'POST',body);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({code:expected});
      expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    }
  });
  it('deletes only an expected-revision draft group', async () => {
    const base = await start();
    const response = await mutate(base,'DELETE',{expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(204);
    const deletion = mocks.query.mock.calls.find(([sql]) => sql.startsWith('DELETE FROM cad_route_groups'));
    expect(deletion?.[1]).toEqual([projectId,designId,groupId,1]);
    expect(deletion?.[0]).toContain("status='draft'");
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it('rolls back a deferred export ownership conflict at DELETE commit and keeps the route readable', async () => {
    const base = await start();
    const fallback = mocks.query.getMockImplementation()!;
    let refuseDeleteCommit = true;
    mocks.query.mockImplementation(async (sql:string,values?:unknown[]) => {
      if (sql === 'COMMIT' && refuseDeleteCommit) {
        refuseDeleteCommit = false;
        throw Object.assign(new Error('Exported tray still references the source group'),{
          code:'23503',constraint:'cad_route_tray_exports_project_id_design_id_route_group_id_fkey',
        });
      }
      return fallback(sql,values);
    });
    const response = await mutate(base,'DELETE',{expectedRevision:1},`/${groupId}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code:'CAD_ROUTE_TRAY_EXPORT_EXISTS',
      message:'Remove the linked entry from the Trays list before removing this route group.',
    });
    expect(mocks.query.mock.calls.slice(-2).map(([sql]) => sql)).toEqual(['COMMIT','ROLLBACK']);
    expect(mocks.release).toHaveBeenCalledOnce();
    const retained = await fetch(base);
    expect(retained.status).toBe(200);
    expect(await retained.json()).toEqual({routes:[route],networkRevision:null});
  });
});
