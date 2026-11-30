// @vitest-environment node
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInstanceCadPorts, normalizeCutLengthMm, STRAIGHT_SOURCE_SHA256, supportsStraightCut } from '../../shared/cadLengths.js';
import { STRAIGHT_SOURCES } from '../../shared/cadStraightSources.js';

const db = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
const storage = vi.hoisted(() => ({ getObjectStream: vi.fn(), getProjectBucket: vi.fn(() => 'isolated-bucket') }));
const converter = vi.hoisted(() => ({ convertStepToMesh: vi.fn() }));
const assembly = vi.hoisted(() => ({ readBoundedSource: vi.fn(), exportStepAssembly: vi.fn() }));
vi.mock('../db.js', () => ({ pool: db }));
vi.mock('../config.js', () => ({ config: { jwtSecret: 'test-only', bcryptRounds: 4 } }));
vi.mock('../services/objectStorageService.js', () => storage);
vi.mock('./converter.js', () => converter);
vi.mock('./stepAssemblyClient.js', () => assembly);
import { cadDesignRouter } from './routes.js';

const project = '00000000-0000-4000-8000-000000000001';
const design = '00000000-0000-4000-8000-000000000002';
const instance = '00000000-0000-4000-8000-000000000003';
const catalog = '00000000-0000-4000-8000-000000000004';
const filename = 'NDX_KL_60-303_F_MED_214.step';
const knownPart = { original_filename: filename, source_sha256: STRAIGHT_SOURCE_SHA256, component_kind: 'straight' };
const transform = { positionMm: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.canEditProject = req.header('x-test-editor') === 'true'; next(); });
  app.use('/api/projects/:projectId/cad-design', cadDesignRouter);
  app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(500).json({ code: 'TEST_FAILURE' }));
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/${project}/cad-design/designs/${design}`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
beforeEach(() => {
  vi.clearAllMocks();
  db.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT c.original_filename,c.source_sha256,p.component_kind') ? [knownPart] : [{ id: instance, revision: 2 }] }));
});
const save = (length: unknown, patch = false, omit = false) => fetch(`${base}/instances${patch ? `/${instance}` : ''}`, {
  method: patch ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', 'x-test-editor': 'true' },
  body: JSON.stringify({ ...(patch ? { expectedRevision: 1 } : { catalogItemId: catalog }), transform, ...(omit ? {} : { lengthMm: length }) }),
});

describe('pinned straight length and connector geometry', () => {
  it('requires the exact approved source hash and filename', () => {
    expect(supportsStraightCut(filename, STRAIGHT_SOURCE_SHA256)).toBe(true);
    expect(supportsStraightCut(filename, '0'.repeat(64))).toBe(false);
    expect(supportsStraightCut('NDX_KLBK_60-303_MED_214.step', STRAIGHT_SOURCE_SHA256)).toBe(false);
  });
  it('moves only the straight end-face and preserves the manufacturer anchors', () => {
    const original = getInstanceCadPorts(filename, STRAIGHT_SOURCE_SHA256);
    const cut = getInstanceCadPorts(filename, STRAIGHT_SOURCE_SHA256, 2500);
    expect(original.find(p => p.id === 'end')?.local.position.z).toBe(6000);
    expect(cut.find(p => p.id === 'end')?.local.position.z).toBe(2500);
    expect(cut.find(p => p.id === 'start')).toEqual(original.find(p => p.id === 'start'));
    expect(getInstanceCadPorts(filename, '0'.repeat(64), 2500)).toEqual([]);
  });
  it('normalizes full source length while rejecting nonfinite and out-of-range values', () => {
    expect(normalizeCutLengthMm(6000)).toBeNull();
    expect(normalizeCutLengthMm(undefined)).toBeNull();
    expect(normalizeCutLengthMm(1250.5)).toBe(1250.5);
    for (const length of [0, -1, 6001, Infinity, NaN]) expect(() => normalizeCutLengthMm(length)).toThrow();
  });
});

describe('proposed instance length API', () => {
  it.each(STRAIGHT_SOURCES)('creates and resizes the verified $filename source', async source => {
    const part = { original_filename: source.filename, source_sha256: source.sha256, component_kind: 'straight' };
    db.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT c.original_filename,c.source_sha256,p.component_kind') ? [part] : [{ id: instance, revision: 2 }] }));
    expect((await save(1500)).status).toBe(201);
    expect(db.query.mock.calls.at(-1)![1][12]).toBe(1500);
    expect((await save(1250.5, true)).status).toBe(200);
    expect(db.query.mock.calls.at(-1)![1].at(-1)).toBe(1250.5);
    const ports = getInstanceCadPorts(source.filename, source.sha256, 1250.5);
    expect(ports.map(port => port.local.position)).toEqual([
      { x: 0, y: source.heightMm / 2, z: 0 },
      { x: 0, y: source.heightMm / 2, z: 1250.5 },
    ]);
    expect(ports[0].profile).toBe(`${source.heightMm}x${source.widthMm}`);
  });
  it.each([0, -1, 1e9+1, '2500', {}])('rejects invalid length %j before database access', async length => {
    expect((await save(length)).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });
  it.each([false,true])('cuts any classified straight source with measured stock (PATCH=%s)', async patch => {
    const part={...knownPart,original_filename:'RMTA20_HYXAL_6000mm.step',source_sha256:'a'.repeat(64),
      source_object_key:'hyxal/source.step',mesh_metadata:{units:'mm',boundsMm:{min:[-122,0,0],max:[122,150,6000]}}};
    db.query.mockImplementation(async(sql:string)=>({rows:sql.includes('SELECT c.original_filename,c.source_sha256,p.component_kind')?[part]:[{id:instance,revision:2}]}));
    assembly.readBoundedSource.mockResolvedValue(Buffer.from('HYXAL STEP'));
    converter.convertStepToMesh.mockResolvedValue({bytes:Buffer.from('{}')});
    expect((await save(2450,patch)).status).toBe(patch?200:201);
    expect(assembly.readBoundedSource).toHaveBeenCalledWith('hyxal/source.step');
    expect(converter.convertStepToMesh).toHaveBeenCalledWith(Buffer.from('HYXAL STEP'),{lengthMm:2450});
    expect(db.query.mock.calls.at(-1)![1].at(-1)).toBe(2450);
  });
  it('uses actual stock length and rejects requests longer than it', async()=>{
    const part={...knownPart,original_filename:'custom.step',source_sha256:'b'.repeat(64),source_object_key:'custom.step',
      mesh_metadata:{units:'mm',boundsMm:{min:[-100,0,0],max:[100,100,9000]}}};
    db.query.mockImplementation(async(sql:string)=>({rows:sql.includes('SELECT c.original_filename,c.source_sha256,p.component_kind')?[part]:[{id:instance,revision:2}]}));
    converter.convertStepToMesh.mockResolvedValue({bytes:Buffer.from('{}')});
    expect((await save(7000)).status).toBe(201);
    expect((await save(9000,true)).status).toBe(200);
    expect(db.query.mock.calls.at(-1)![1].at(-1)).toBeNull();
    db.query.mockClear();
    expect((await save(9001)).status).toBe(400);
    expect(db.query).toHaveBeenCalledOnce();
  });
  it('rejects failed geometry before saving a generic cut',async()=>{
    const part={...knownPart,original_filename:'bad.step',source_sha256:'c'.repeat(64),source_object_key:'bad.step',
      mesh_metadata:{units:'mm',boundsMm:{min:[-100,0,0],max:[100,100,6000]}}};
    db.query.mockResolvedValue({rows:[part]});
    converter.convertStepToMesh.mockRejectedValue(new Error('Invalid B-Rep'));
    const response=await save(2450);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({code:'CUT_GEOMETRY_INVALID'});
    expect(db.query).toHaveBeenCalledOnce();
  });
  it('rejects known stock overlength after source lookup',async()=>{
    const response=await save(6001);
    expect(response.status).toBe(400);
    expect(db.query).toHaveBeenCalledOnce();
  });
  it('creates a cut using a scoped, verified Materials straight revision', async () => {
    expect((await save(2500)).status).toBe(201);
    expect(db.query.mock.calls[0][1]).toEqual([project, catalog]);
    const [sql, values] = db.query.mock.calls[1];
    expect(sql).toContain('cut_length_mm');
    expect(values[12]).toBe(2500);
  });
  it.each([{ ...knownPart, component_kind: 'bend' }, { ...knownPart, source_sha256: '0'.repeat(64) }])('rejects cuts for unapproved or mislabeled components', async part => {
    db.query.mockResolvedValue({ rows: [part] });
    const response = await save(2500);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: 'CUT_LENGTH_UNSUPPORTED' });
    expect(db.query).toHaveBeenCalledOnce();
  });
  it('retains backwards-compatible original length on an omitted POST value', async () => {
    expect((await save(undefined, false, true)).status).toBe(201);
    expect(db.query.mock.calls[0][1][12]).toBeNull();
  });
  it.each([[undefined, true, false, null], [null, false, true, null], [2500, false, true, 2500], [6000, false, true, null]])(
    'PATCH preserves omission and supports explicit reset: %j', async (length, omit, hasLength, stored) => {
      expect((await save(length, true, omit as boolean)).status).toBe(200);
      const [sql, values] = db.query.mock.calls.at(-1)!;
      expect(sql).toContain('ELSE i.cut_length_mm END');
      expect(sql).toContain('NOT EXISTS');
      expect(sql).toContain('cc.source_instance_id=i.id OR cc.target_instance_id=i.id');
      expect(values.slice(11)).toEqual([hasLength, stored]);
    },
  );
  it('rejects stale, inactive or connected updates', async () => {
    db.query.mockResolvedValue({ rows: [] });
    expect((await save(null, true)).status).toBe(409);
  });
  it('generates a private cut mesh from the stored source and length only', async () => {
    db.query.mockResolvedValue({ rows: [{ ...knownPart, cut_length_mm: 2500, source_object_key: 'canonical/source.step', mesh_object_key: 'canonical/mesh.json' }] });
    const source = Buffer.from('pinned STEP bytes');
    assembly.readBoundedSource.mockResolvedValue(source);
    converter.convertStepToMesh.mockResolvedValue({ bytes: Buffer.from('{"cut":2500}') });
    const response = await fetch(`${base}/instances/${instance}/mesh?lengthMm=100&source=untrusted`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ cut: 2500 });
    expect(db.query.mock.calls[0][1]).toEqual([project, design, instance]);
    expect(assembly.readBoundedSource).toHaveBeenCalledWith('canonical/source.step');
    expect(converter.convertStepToMesh).toHaveBeenCalledWith(source, { lengthMm: 2500 });
    expect(storage.getObjectStream).not.toHaveBeenCalled();
  });
  it('reloads saved generic cuts using their pinned measured source',async()=>{
    const part={...knownPart,original_filename:'RMTA40.step',source_sha256:'d'.repeat(64),source_object_key:'rmta40.step',
      cut_length_mm:1250,mesh_metadata:{units:'mm',boundsMm:{min:[-222,0,0],max:[222,150,6000]}}};
    db.query.mockResolvedValue({rows:[part]});
    assembly.readBoundedSource.mockResolvedValue(Buffer.from('RMTA40 STEP'));
    converter.convertStepToMesh.mockResolvedValue({bytes:Buffer.from('{"cut":1250}')});
    const response=await fetch(`${base}/instances/${instance}/mesh`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({cut:1250});
    expect(converter.convertStepToMesh).toHaveBeenCalledWith(Buffer.from('RMTA40 STEP'),{lengthMm:1250});
  });
  it('streams the original mesh when no cut is saved', async () => {
    db.query.mockResolvedValue({ rows: [{ ...knownPart, cut_length_mm: null, mesh_object_key: 'canonical/mesh.json' }] });
    storage.getObjectStream.mockResolvedValue(Readable.from(['{"original":true}']));
    const response = await fetch(`${base}/instances/${instance}/mesh`);
    expect(await response.json()).toEqual({ original: true });
    expect(storage.getObjectStream).toHaveBeenCalledWith('isolated-bucket','canonical/mesh.json');
    expect(converter.convertStepToMesh).not.toHaveBeenCalled();
  });
  it('keeps MTO quantity groups separate by cut length and includes measured total length', async () => {
    const part={id:instance,revision:1,catalog_item_id:catalog,catalog_id:catalog,manufacturer:'NDX',part_number:'KL',family:'KL',component_kind:'straight',
      source_sha256:STRAIGHT_SOURCE_SHA256,original_filename:filename,source_object_key:'canonical/source.step',material_asset_id:catalog,cad_revision:1,cut_length_mm:2500,
      x_mm:0,y_mm:0,z_mm:0,qx:0,qy:0,qz:0,qw:1};
    const parts=[part,{...part,id:'00000000-0000-4000-8000-000000000005'}];
    const client={query:vi.fn(async(sql:string)=>{
      if(sql.startsWith('SELECT model_version_id,revision'))return {rows:[{model_version_id:catalog,revision:4}]};
      if(sql.startsWith('SELECT id FROM cad_design_instances'))return {rows:parts.map(row=>({id:row.id}))};
      if(sql.startsWith('SELECT i.id,i.revision'))return {rows:parts};return {rows:[]};
    }),release:vi.fn()};db.connect.mockResolvedValue(client);
    const response = await fetch(`${base}/materials.csv`);
    const csv = await response.text();
    expect(csv).toContain('"Length (mm)","Total length (m)"');
    expect(csv).toContain(',"2","2500","5"');
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('i.id=ANY($3::uuid[])'),expect.any(Array));
  });
  it('forwards saved cut lengths in STEP export without changing the pinned part source', async () => {
    const part = {id:instance,revision:1,catalog_item_id:catalog,catalog_id:catalog,manufacturer:'NDX',part_number:'KL',family:'KL',material_asset_id:catalog,cad_revision:1,component_kind:'straight',source_sha256:STRAIGHT_SOURCE_SHA256,
      original_filename: filename, source_object_key: 'canonical/source.step', cut_length_mm: 2500, x_mm: 0, y_mm: 0, z_mm: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
    const client={query:vi.fn(async(sql:string)=>{
      if(sql.startsWith('SELECT model_version_id,revision'))return {rows:[{model_version_id:catalog,revision:4}]};
      if(sql.startsWith('SELECT id FROM cad_design_instances'))return {rows:[{id:instance}]};
      if(sql.startsWith('SELECT i.id,i.revision'))return {rows:[part]};return {rows:[]};
    }),release:vi.fn()};db.connect.mockResolvedValue(client);
    assembly.exportStepAssembly.mockResolvedValue(Buffer.from('ISO-10303-21;'));
    expect((await fetch(`${base}/assembly.step`)).status).toBe(200);
    expect(assembly.exportStepAssembly).toHaveBeenCalledWith([expect.objectContaining({...part,metadata:expect.objectContaining({instanceId:part.id,actualLengthMm:2500})})]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('i.cut_length_mm'),expect.any(Array));
  });
  it.each([[2500, 201], [6000, 409]])('checks saved connectors at the shortened end rather than source Z=%s', async (targetZ, status) => {
    const targetId = '00000000-0000-4000-8000-000000000005';
    const client = { query: vi.fn(), release: vi.fn() };
    db.connect.mockResolvedValue(client);
    const common = { catalog_item_id: catalog, x_mm: 0, y_mm: 0, qx: 0, qy: 0, qz: 0, qw: 1, original_filename: filename, source_sha256: STRAIGHT_SOURCE_SHA256, port_type: 'tray-end-face' };
    client.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT d.id FROM cad_designs')) return { rows: [{ id: design }] };
      if (sql.includes('SELECT i.id AS instance_id')) {
        const isSource = values?.[2] === instance;
        const name = isSource ? 'end' : 'start';
        return { rows: [{ ...common, instance_id: isSource ? instance : targetId,
          z_mm: isSource ? 0 : targetZ, cut_length_mm: isSource ? 2500 : null,
          port_id: isSource ? catalog : targetId, port_name: name,
          local_transform: getInstanceCadPorts(filename, STRAIGHT_SOURCE_SHA256).find(p => p.id === name)?.local }] };
      }
      return { rows: [] };
    });
    const response = await fetch(`${base}/connections`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-editor': 'true' },
      body: JSON.stringify({ sourceInstanceId: instance, sourcePortName: 'end', targetInstanceId: targetId, targetPortName: 'start' }),
    });
    expect(response.status).toBe(status);
    expect(client.release).toHaveBeenCalledOnce();
  });
});
