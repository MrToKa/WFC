import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouteController } from '../routes.mjs';

const bindings = (roots = ['dbid:2', 'dbid:3']) => ({
  schemaVersion: 'wfc.viewer.routing-bindings.v1', modelVersionId: '22222222-2222-4222-8222-222222222222',
  contentFingerprint: 'a'.repeat(64), selectionRevision: '12', aggregateId: '33333333-3333-4333-8333-333333333333',
  bindings: [{ routeName: '/A105', rootObjectIds: roots }],
});

function fixture(t, nodes = { 1: { name: 'Model', parent: null }, 2: { name: '/A105-x', parent: 1, fragment: true }, 3: { name: '/A105-y', parent: 1, fragment: true } }) {
  const previous = { window: globalThis.window, Autodesk: globalThis.Autodesk };
  const facts = { isolates: [], fits: [], meshes: [], removed: [], vertices: [], disposed: 0, materialWrites: 0 };
  class Vector {
    constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(value) { return this.set(value.x, value.y, value.z); }
    clone() { return new Vector(this.x, this.y, this.z); }
    add(value) { return this.set(this.x + value.x, this.y + value.y, this.z + value.z); }
    sub(value) { return this.set(this.x - value.x, this.y - value.y, this.z - value.z); }
    multiplyScalar(value) { return this.set(this.x * value, this.y * value, this.z * value); }
    length() { return Math.hypot(this.x, this.y, this.z); }
  }
  class Resource { constructor(options) { this.options = options; } dispose() { facts.disposed++; } }
  class Mesh { constructor(geometry, material) { this.geometry = geometry; this.material = material; this.position = new Vector(); this.scale = new Vector(); this.quaternion = { setFromUnitVectors() {} }; } }
  const tree = {
    getRootId: () => 1, getNodeParentId: id => nodes[id]?.parent, getNodeName: id => nodes[id]?.name,
    getChildCount: id => Object.values(nodes).filter(value => value.parent === id).length,
    enumNodeChildren(id, callback, recursive) {
      const visit = parent => {
        for (const key of Object.keys(nodes)) if (nodes[key].parent === parent) {
          const child = Number(key); if (callback(child)) return true;
          if (recursive && visit(child)) return true;
        }
        return false;
      };
      visit(id);
    },
    enumNodeFragments(id, callback) { if (nodes[id]?.fragment) callback(id); },
  };
  const model = { getInstanceTree: () => tree, getFragmentList: () => ({ getGeometry: id => ({ id }), getWorldMatrix() {} }) };
  const viewer = { model, prefs: { get: () => true },
    impl: { showGhosting: false, fadeMaterial: { opacity: 0.4, variants: [{ opacity: 0.5 }] }, toggleGhosting(value) { this.showGhosting = value; }, invalidate() {} },
    overlays: { addScene() {}, removeScene() {}, addMesh(mesh) { facts.meshes.push(mesh); }, removeMesh(mesh) { facts.removed.push(mesh); } },
    isolate(ids) { facts.isolates.push(ids); }, fitToView(ids) { facts.fits.push(ids); }, clearSelection() {}, setGhosting() {}, setThemingColor() { facts.materialWrites++; },
  };
  globalThis.window = { THREE: { Matrix4: class {}, Vector3: Vector, MeshBasicMaterial: Resource, CylinderGeometry: Resource, SphereGeometry: Resource, Mesh } };
  globalThis.Autodesk = { Viewing: { Private: { enumMeshVertices(geometry, callback) {
    facts.vertices.push(geometry.id);
    const start = (geometry.id - 2) * 10;
    for (const x of [start, start + 10]) for (const y of [-0.2, 0.2]) for (const z of [-0.05, 0.05]) callback({ x, y, z });
  } } } };
  const controller = createRouteController(viewer);
  t.after(() => { controller.dispose(); Object.assign(globalThis, previous); });
  return { controller, viewer, tree, facts, nodes };
}
function nativeVisibility(f) {
  const changes=[];const manager={getDefaultVisibility:()=>true,getVisibility:()=>[],setVisibility:(visible,states)=>changes.push({visible,states}),
    setAllVisibility:visible=>changes.push({visible})};f.viewer.model.visibilityManager=manager;return changes;
}

test('published multiple roots resolve one unchanged project code without suffix guessing', async t => {
  const f = fixture(t);
  const missing = await f.controller.showRoute('/A105');
  assert.equal(missing.segments[0].status, 'missing'); assert.equal(missing.lineCount, 0);
  const result = await f.controller.showRoute('/A105', { routingBindings: bindings() });
  assert.equal(result.segments.length, 1); assert.equal(result.segments[0].status, 'found');
  assert.equal(result.segments[0].count, 1); assert.equal(result.segments[0].mapped, true); assert.equal(result.segments[0].drawable, true);
  assert.deepEqual(result.segments[0].ids, [2, 3]); assert.equal(result.matchedCount, 1); assert.equal(result.drawableCount, 1); assert.ok(result.lineCount > 0);
  assert.deepEqual(f.facts.isolates.at(-1), [2, 3]); assert.deepEqual(f.facts.fits.at(-1), [2, 3]);
  assert.deepEqual(f.facts.vertices, [2, 3]);
});

test('saved route shows both equipment locations together with the trays and restores visibility on Hide', async t => {
  const f = fixture(t, {
    1: { name: 'Model', parent: null },
    2: { name: 'BC908', parent: 1, fragment: true },
    3: { name: 'BC024', parent: 1, fragment: true },
    4: { name: 'MSR_15-JB_Prod12_03', parent: 1, fragment: true },
    5: { name: '15-PT-3414', parent: 1, fragment: true },
    6: { name: 'Second instrument part', parent: 5, fragment: true },
  });
  const visibility = nativeVisibility(f);
  const result = await f.controller.showRoute('/BC908/BC024/SECONDARY', {
    endpointObjectIds: [4, 5, 6, 1, 999],
  });
  assert.equal(result.lineCount, 1);
  assert.deepEqual(f.facts.isolates.at(-1), [2, 3, 4, 5, 6]);
  assert.deepEqual(f.facts.vertices, [2, 3]);
  f.controller.clearRoute({ preserveCamera: true });
  assert.deepEqual(visibility.at(-1), { visible: true, states: [] });
});

test('saved mixed CAD and SDK routing resolves and draws native names absent from the SDK tree', async t => {
  const f = fixture(t, { 1: { name: 'Model', parent: null }, 2: { name: 'BC025', parent: 1, fragment: true }, 3: { name: 'BC026', parent: 1, fragment: true } });
  Object.assign(f.viewer.model, { getUnitScale: () => 1, getUpVector: () => [0, 0, 1], getGlobalOffset: () => [0, 0, 0] });
  const published = { ...bindings(), schemaVersion: 'wfc.viewer.routing-bindings.v2', bindings: [], cadBindings: [
    { routeName: '/BC027-2', paths: [{ pointsMetres: [[-4, 0, 0], [-2, 0, 0]], widthMetres: .3 }] },
    { routeName: '/BC027-1', paths: [{ pointsMetres: [[-2, 0, 0], [-1, 0, 0], [0, 0, 0]], widthMetres: .3 }] },
  ] };
  const result = await f.controller.showRoute('/SECONDARY/BC027-2/BC027-1/BC025/BC026/SECONDARY', { routingBindings: published });
  assert.deepEqual(result.segments.map(value => value.status), ['found', 'found', 'found', 'found']);
  assert.equal(result.drawableCount, 4); assert.ok(result.lineCount > 0);
  assert.deepEqual(result.diagnostics.order.map(value => value.token), ['BC027-2', 'BC027-1', 'BC025', 'BC026']);
  assert.deepEqual(result.diagnostics.order[0].start, [-4, 0, 0]);
  let fitted;
  window.THREE.Box3=class{points=[];expandByPoint(point){this.points.push(point);return this;}};
  f.viewer.navigation={fitBounds(_instant,bounds){fitted=bounds;}};
  await f.controller.showRoute('/BC027-2/BC027-1/BC025/BC026',{routingBindings:published});
  assert.ok(fitted.points.some(point=>point.x===-4));assert.ok(fitted.points.some(point=>point.x===20));
});

test('native saved centerlines retain every bend vertex and convert world metres and width exactly once', async t => {
  const f = fixture(t);
  const visibility=nativeVisibility(f);
  Object.assign(f.viewer.model, { getUnitScale: () => .001, getUpVector: () => [0,0,1], getGlobalOffset: () => [1000,2000,3000] });
  let fitted;
  window.THREE.Box3 = class { points = []; expandByPoint(point) { this.points.push(point); return this; } };
  f.viewer.navigation = { fitBounds(_instant, bounds) { fitted = bounds; } };
  const centerline = [[1,2,3],[1.1,2,3],[1.2,2.1,3],[1.2,2.2,3]];
  const published = { ...bindings(), schemaVersion:'wfc.viewer.routing-bindings.v2',bindings:[],
    cadBindings:[{routeName:'/BC027-1',paths:[{pointsMetres:centerline,widthMetres:.3}]}] };
  const result = await f.controller.showRoute('/BC027-1',{routingBindings:published});
  assert.equal(result.segments[0].status,'found'); assert.equal(result.diagnostics.order[0].method,'published-cad-centerline');
  assert.equal(result.diagnostics.order[0].width,300); assert.equal(result.diagnostics.bends.fallback,0);
  assert.deepEqual(fitted.points.map(point=>[point.x,point.y,point.z]),centerline.map(point=>point.map((value,i)=>value/.001-[1000,2000,3000][i])));
  assert.equal(f.facts.vertices.length,0); // No source SDK identity or fitted mesh substitutes for native CAD geometry.
  assert.deepEqual(visibility[0],{visible:false});assert.equal(f.viewer.impl.fadeMaterial.opacity,.025);
  const fits = f.facts.fits.length; f.controller.fitRoute(); assert.equal(f.facts.fits.length,fits);
  const focus=fitted;f.controller.clearRoute({preserveCamera:true});assert.equal(fitted,focus);
  assert.deepEqual(visibility.at(-1),{visible:true,states:[]});
});

test('saved -WG-7308 preview displays its endpoints and written order in an offset, millimetre-scale viewer', async t => {
  const f = fixture(t);
  nativeVisibility(f);
  const unitScale = .001, offset = [5000, 60000, 10000];
  Object.assign(f.viewer.model, {
    getUnitScale: () => unitScale, getUpVector: () => [0, 0, 1], getGlobalOffset: () => offset,
  });
  let fitted;
  window.THREE.Box3 = class {
    points = [];
    expandByPoint(point) { this.points.push([point.x, point.y, point.z]); return this; }
  };
  f.viewer.navigation = { fitBounds(_instant, bounds) { fitted = bounds; } };

  // Saved text and endpoints are from the reported cable. The archived project
  // trace contains BC022, BC021 and BC023. BC907 is illustrative.
  const from = [15.166498219775821, 70.48999990102271, 13.079999998941831];
  const to = [7.669998219775822, 69.52053115102271, 13.452350005045348];
  const routing = '/BC907/BC022/BC021/BC023/SECONDARY';
  const trayPaths = {
    BC907: [[12.199998219775821, 70.9, 14.887499968424255], [17.5, 70.9, 14.887499968424255]],
    BC022: [[12.199998219775821, 66.90999990102274, 14.887499968424255], [12.199998219775821, 80.49999990102275, 14.887499968424255]],
    BC021: [[5.249998219775828, 66.3099999010227, 15.337499968424254], [12.009998219775827, 66.3099999010227, 15.337499968424254]],
    BC023: [[6.999998219775819, 66.91001357289775, 14.887499968424255], [6.999998219775819, 78.75117372914775, 14.887499968424255]],
  };
  const published = {
    ...bindings(), schemaVersion: 'wfc.viewer.routing-bindings.v2', bindings: [],
    cadBindings: Object.entries(trayPaths).map(([token, pointsMetres]) => ({
      routeName: '/' + token, paths: [{ pointsMetres, widthMetres: .3 }],
    })),
  };
  const geometry = await f.controller.showRoute(routing, { routingBindings: published, endpoints: { from, to }, geometryOnly: true });
  assert.equal(geometry.complete, true);
  assert.equal(f.facts.meshes.length, 0);
  for (const [actual, expected] of [[geometry.lines[0][0], from], [geometry.lines.at(-1).at(-1), to]]) {
    expected.forEach((value, axis) => assert.ok(Math.abs(value - actual[axis]) < 1e-8));
  }
  const result = await f.controller.showRoute(routing, { routingBindings: published, endpoints: { from, to } });
  assert.equal(result.lineCount, 1);
  assert.equal(result.drawableCount, 4);
  assert.deepEqual(result.diagnostics.groupClips.map(group => group.token), Object.keys(trayPaths));
  assert.ok(f.facts.meshes.length > 0);
  assert.equal(f.facts.meshes[0].material.options.color, 0x279653);
  assert.ok(f.facts.meshes.slice(1, -1).every(mesh => mesh.material.options.color === 0xffe600));
  assert.equal(f.facts.meshes.at(-1).material.options.color, 0x2371ce);

  const toDisplay = point => point.map((value, axis) => value / unitScale - offset[axis]);
  const points = fitted.points;
  assert.deepEqual(points[0], toDisplay(from));
  assert.deepEqual(points.at(-1), toDisplay(to));
  const firstTrayPort = [from[0], trayPaths.BC907[0][1], trayPaths.BC907[0][2]];
  const lastTrayPort = [trayPaths.BC023[0][0], to[1], trayPaths.BC023[0][2]];
  for (const [actual, expected] of [[points[1], firstTrayPort], [points.at(-2), lastTrayPort]]) {
    toDisplay(expected).forEach((value, axis) => assert.ok(Math.abs(actual[axis] - value) < 1e-6));
  }
});

test('withdrawn native names cannot reuse a preceding CAD response and unknown names remain missing', async t => {
  const f = fixture(t); Object.assign(f.viewer.model,{getUnitScale:()=>1,getUpVector:()=>[0,0,1],getGlobalOffset:()=>[0,0,0]});
  nativeVisibility(f);
  const published={...bindings(),schemaVersion:'wfc.viewer.routing-bindings.v2',bindings:[],cadBindings:[
    {routeName:'/BC027-2',paths:[{pointsMetres:[[0,0,0],[1,0,0]],widthMetres:.3},{pointsMetres:[[1,0,0],[2,0,0]],widthMetres:.3}]}]};
  const first=await f.controller.showRoute('/BC027-2/UNKNOWN',{routingBindings:published});
  assert.equal(first.segments[0].count,1);assert.equal(first.drawableCount,1);assert.equal(first.segments[1].status,'missing');
  const after=await f.controller.showRoute('/BC027-2',{routingBindings:{...bindings(),bindings:[]}});
  assert.equal(after.segments[0].status,'missing');assert.equal(after.drawableCount,0);
});

test('mapped leaf geometry keeps original colors, a yellow line and filled Ghost; Clear restores appearance', async t => {
  const f = fixture(t); await f.controller.showRoute('/A105', { routingBindings: bindings(['dbid:2']) });
  assert.equal(f.facts.materialWrites, 0); assert.ok(f.facts.meshes.length > 0);
  assert.ok(f.facts.meshes.every(mesh => mesh.material.options.color === 0xffe600));
  assert.equal(f.viewer.impl.showGhosting, true); assert.equal(f.viewer.impl.fadeMaterial.opacity, 0.025);
  assert.equal(f.viewer.impl.fadeMaterial.variants[0].opacity, 0.025);
  f.controller.clearRoute();
  assert.deepEqual(f.facts.isolates.at(-1), []); assert.equal(f.viewer.impl.showGhosting, false);
  assert.equal(f.viewer.impl.fadeMaterial.opacity, 0.4); assert.equal(f.viewer.impl.fadeMaterial.variants[0].opacity, 0.5);
  assert.equal(f.facts.removed.length, f.facts.meshes.length); assert.equal(f.facts.disposed, 3);
});

test('preparation restores a legacy route appearance without fitting the model', async t => {
  const f = fixture(t);
  f.viewer.model.visibilityManager = { getDefaultVisibility: () => true, getVisibility: () => [], setVisibility() {} };
  await f.controller.showRoute('/A105', { routingBindings: bindings(['dbid:2']) });
  const fits = f.facts.fits.length;
  f.controller.prepareForVisibilityObservation();
  assert.equal(f.facts.fits.length, fits);
  assert.equal(f.viewer.impl.fadeMaterial.opacity, 0.4);
  assert.equal(f.facts.removed.length, f.facts.meshes.length);
  f.controller.clearRoute({ preserveCamera: true }); assert.equal(f.facts.fits.length, fits);
  f.controller.clearRoute(); assert.equal(f.facts.fits.length, fits + 1);
});

test('unmapped routes retain exact normalized-name fallback and occurrence order', async t => {
  const f = fixture(t); const response = { ...bindings(), bindings: [] };
  const result = await f.controller.showRoute('/A105-x/A105-x/MISSING', { routingBindings: response });
  assert.deepEqual(result.segments.map(value => [value.token, value.status, value.count, value.mapped]), [['A105-x', 'found', 1, undefined], ['A105-x', 'found', 1, undefined], ['MISSING', 'missing', 0, undefined]]);
  assert.deepEqual(f.facts.isolates.at(-1), [2]);
});

test('missing/global/nested mapped roots fail before isolation or geometry reads', async t => {
  const f = fixture(t);
  for (const roots of [['dbid:999'], ['dbid:1']]) await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings(roots) }), { code: 'ROUTING_BINDINGS_INVALID' });
  f.nodes[3].parent = 2;
  await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings() }), { code: 'ROUTING_BINDINGS_INVALID' });
  assert.equal(f.facts.vertices.length, 0); assert.equal(f.facts.isolates.length, 0);
});

test('ancestry is checked for cycles, unavailable parents and exact-fallback overlaps', async t => {
  const f = fixture(t); await f.controller.prepareIndex();
  f.tree.getNodeParentId = id => id === 2 ? 3 : id === 3 ? 2 : null;
  await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings(['dbid:2']) }), { code: 'ROUTING_BINDINGS_INVALID' });
  f.tree.getNodeParentId = () => undefined;
  await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings(['dbid:2']) }), { code: 'ROUTING_BINDINGS_INVALID' });
  f.tree.getNodeParentId = id => id === 3 ? 2 : id === 2 ? 1 : null;
  await assert.rejects(f.controller.showRoute('/A105/A105-y', { routingBindings: bindings(['dbid:2']) }), { code: 'ROUTING_BINDINGS_INVALID' });
  assert.equal(f.facts.vertices.length, 0); assert.equal(f.facts.isolates.length, 0);
});

test('all published ownership is checked even when the requested route uses an unmapped name', async t => {
  const f = fixture(t);
  await assert.rejects(f.controller.showRoute('/A105-x', { routingBindings: bindings(['dbid:999']) }), { code: 'ROUTING_BINDINGS_INVALID' });
  assert.equal(f.facts.isolates.length, 0);
});

test('logical multi-root segments retain the shared 128-profile budget', async t => {
  const nodes = { 1: { name: 'Model', parent: null }, 2: { name: '/A105-x', parent: 1 }, 3: { name: '/A105-y', parent: 1 } };
  for (let i = 0; i < 129; i++) nodes[i + 4] = { name: `Part-${i}`, parent: i < 65 ? 2 : 3, fragment: true };
  const f = fixture(t, nodes);
  await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings() }), { code: 'ROUTING_BINDINGS_INVALID' });
  assert.equal(f.facts.isolates.length, 0);
});

test('published roots cannot bypass the existing 1,024-descendant bound', async t => {
  const nodes = { 1: { name: 'Model', parent: null }, 2: { name: '/A105-x', parent: 1 } };
  for (let i = 0; i < 1025; i++) nodes[i + 3] = { name: `Part-${i}`, parent: 2 };
  const f = fixture(t, nodes);
  await assert.rejects(f.controller.showRoute('/A105', { routingBindings: bindings(['dbid:2']) }));
  assert.equal(f.facts.isolates.length, 0); assert.equal(f.facts.vertices.length, 0);
});
