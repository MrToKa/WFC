import { modelCoordinates, TRAY_HIGHLIGHT_RGB } from './pathfinder.mjs';
import { installCadPropertyPanel, validateCadProperties } from './cad-properties.mjs';
import { createCadTreeController } from './cad-tree.mjs';

/**
 * Dynamic Scene API model layered over the currently loaded client SVF.
 * Input mesh coordinates are local CAD millimetres; input translation is
 * canonical world millimetres (Z-up). Nothing mutates the original SVF model.
 */
export function createCadSceneController(viewer, { window, sourceModel }) {
  const av = window.Autodesk.Viewing;
  const scene = av.Scene;
  const math = av.Math;
  if (
    !scene?.BufferGeometry ||
    !scene?.BufferAttribute ||
    !scene?.UnlitMaterial ||
    !math?.Matrix4 ||
    !math?.Quaternion ||
    !math?.Vector3
  ) {
    throw new Error('CAD Scene API is unavailable in this Viewer build.');
  }
  const coordinates = modelCoordinates(sourceModel);
  const localMeshScale = 0.001 / coordinates.scale, defaultColor = 0xd9ab33;
  let dynamicModel = null;
  const registry = new Map();
  const colors = new Map();
  const materials = new Map();
  const tintedMaterials = new WeakSet();
  let peekIds = null, peekVisibility = new Map();
  const properties = new Map();
  // Membership comes from the saved group even when section metadata is absent.
  const routeNames = new Map();
  const positions = new Map();
  let propertyPanel;
  let sourceAssignments = new Map();
  let tree;
  let disposed = false;
  let routeFilter = null;
  const routeKey = value => String(value ?? '').normalize('NFKC').trim().replace(/^\/+|\/+$/g, '').toUpperCase();

  function cadMaterial(color) {
    // SDK 7.130 Scene.UnlitMaterial is MeshBasicMaterial with environment maps
    // disabled. Keep annotation RGB stable under the source model's HDR lights
    // and fog while retaining normal depth occlusion against its geometry.
    return new scene.UnlitMaterial({
      color,
      side: scene.Side.Double,
      opacity: 1,
      transparent: false,
      depthTest: true,
      depthWrite: true,
      fog: false,
    });
  }

  function releaseDynamicModel() {
    if (!dynamicModel) return;
    const owned = dynamicModel;
    dynamicModel = null;
    // hideModel retains the model and GPU resources in the hidden-model queue.
    // Unload only the model created by this controller, never the client SVF.
    try {
      viewer.unloadModel(owned);
    } catch {
      // Adapter teardown immediately calls viewer.finish(), which completes cleanup.
      try {
        viewer.hideModel(owned.id);
      } catch {
        /* Best effort during teardown */
      }
    }
  }

  function ensureScene() {
    if (disposed) throw new Error('CAD scene is disposed.');
    if (!dynamicModel) {
      dynamicModel = new av.Model();
      viewer.showModel(dynamicModel);
      // Preserve the client model as the authoritative WFC active model.
      if (viewer.model !== sourceModel) {
        releaseDynamicModel();
        throw new Error('The dynamic model changed the client model identity.');
      }
      tree = createCadTreeController(viewer, av, dynamicModel, window);
    }
    return dynamicModel.getInstances();
  }

  function matrix(transform) {
    const [x, y, z] = coordinates.toDisplay([
      transform.positionMm.x / 1000,
      transform.positionMm.y / 1000,
      transform.positionMm.z / 1000,
    ]);
    const q = transform.rotation;
    return new math.Matrix4().compose(
      new math.Vector3(x, y, z),
      new math.Quaternion(q.x, q.y, q.z, q.w),
      new math.Vector3(localMeshScale, localMeshScale, localMeshScale),
    );
  }

  function validateMesh(mesh) {
    if (
      !mesh ||
      mesh.schemaVersion !== 1 ||
      mesh.units !== 'mm' ||
      !Number.isInteger(mesh.triangleCount) ||
      mesh.triangleCount < 1 ||
      mesh.triangleCount > 20000 ||
      !Array.isArray(mesh.positions) ||
      !Array.isArray(mesh.normals) ||
      !Array.isArray(mesh.indices) ||
      mesh.positions.length !== mesh.triangleCount * 9 ||
      mesh.normals.length !== mesh.positions.length ||
      mesh.indices.length !== mesh.triangleCount * 3 ||
      mesh.positions.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e9) ||
      mesh.normals.some((v) => !Number.isFinite(v) || Math.abs(v) > 1.001) ||
      mesh.indices.some((id, i) => id !== i)
    ) {
      throw new Error('The component mesh was invalid or exceeded its limits.');
    }
  }

  function add(componentId, mesh, transform) {
    // Rehydration after switching tabs may reuse the same component UUID.
    // Replace only this dynamic instance, never mutate the client SVF.
    const savedHidden = registry.has(componentId) &&
      dynamicModel?.getObjectTree()?.isNodeHidden(tree.objectId(componentId));
    const savedColor = colors.get(componentId);
    const savedProperties = properties.get(componentId);
    const savedRouteName = routeNames.get(componentId);
    validateMesh(mesh);
    const selection = registry.has(componentId) ? remove(componentId, true) : null;
    const instances = ensureScene();
    const geometry = new scene.BufferGeometry();
    geometry.setAttribute(
      'position',
      new scene.BufferAttribute(new Float32Array(mesh.positions), 3),
    );
    geometry.setAttribute('normal', new scene.BufferAttribute(new Float32Array(mesh.normals), 3));
    const ids =
      mesh.indices.length <= 65535 ? new Uint16Array(mesh.indices) : new Uint32Array(mesh.indices);
    geometry.setIndices(ids);
    const material = cadMaterial(
      savedColor == null ? defaultColor : Number.parseInt(savedColor.slice(1), 16),
    );
    const instanceId = instances.add(geometry, material, matrix(transform));
    if (instanceId < 0) throw new Error('The Viewer rejected CAD geometry.');
    registry.set(componentId, instanceId);
    if (savedRouteName !== undefined) routeNames.set(componentId, savedRouteName);
    materials.set(componentId, material);
    if (savedColor != null) colors.set(componentId, savedColor);
    positions.set(componentId, { ...transform.positionMm });
    if (savedProperties)
      properties.set(componentId, { ...savedProperties, positionMm: positions.get(componentId) });
    tree.upsert(componentId, instanceId, properties.get(componentId));
    if (savedHidden) setVisibility(componentId, false);
    if (routeFilter !== null) applyRouteVisibility(componentId);
    applyPeek(componentId);
    restoreOwnedSelection(selection);
    viewer.refresh(true);
  }

  function update(componentId, transform) {
    const id = registry.get(componentId);
    if (id === undefined || !dynamicModel) throw new Error('Unknown CAD instance.');
    // Autodesk does not guarantee a boolean return value for this mutation.
    dynamicModel.getInstances().setTransformWorld(id, matrix(transform));
    // Retain the saved world anchor, before model offset/unit conversion.
    positions.set(componentId, { ...transform.positionMm });
    const section = properties.get(componentId);
    if (section)
      properties.set(componentId, { ...section, positionMm: positions.get(componentId) });
    propertyPanel?.refresh();
    viewer.refresh(true);
  }

  function clearOwnedSelection() {
    const selected = viewer.getAggregateSelection?.() ?? [];
    const own = selected.find((row) => row.model === dynamicModel);
    if (!own?.selection.length) return null;
    const visible = viewer
      .getExtension?.('Autodesk.PropertiesManager')
      ?.getPanel?.()
      ?.isVisible?.();
    viewer.setAggregateSelection(
      selected.map((row) =>
        row.model === dynamicModel ? { model: dynamicModel, selection: [] } : row,
      ),
    );
    return { ids: [...own.selection], visible };
  }

  function restoreOwnedSelection(selection) {
    if (!selection || !dynamicModel) return;
    const selected = viewer.getAggregateSelection();
    const ids = selection.ids.filter((id) => dynamicModel.getObjectTree()?.getNodeIndex(id));
    viewer.setAggregateSelection([
      ...selected.filter((row) => row.model !== dynamicModel),
      { model: dynamicModel, selection: ids },
    ]);
    if (selection.visible === false)
      viewer.getExtension('Autodesk.PropertiesManager')?.getPanel?.()?.setVisible(false);
  }

  function remove(componentId, keepIdentity = false) {
    const id = registry.get(componentId);
    if (id === undefined || !dynamicModel) {
      tree?.remove(componentId);
      return null;
    }
    // Unmark old group/leaf highlights before the SDK releases the fragment.
    // Restore every surviving owned node afterwards, keeping source selection.
    const selection = clearOwnedSelection();
    dynamicModel.getInstances().remove(id);
    registry.delete(componentId);
    materials.delete(componentId);
    colors.delete(componentId);
    properties.delete(componentId);
    routeNames.delete(componentId);
    positions.delete(componentId);
    tree.remove(componentId, keepIdentity);
    if (!keepIdentity) restoreOwnedSelection(selection);
    propertyPanel?.refresh();
    viewer.refresh(true);
    return selection;
  }

  function setColor(componentId, color) {
    if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color))
      throw new Error('Invalid CAD color.');
    const id = registry.get(componentId);
    if (disposed || id === undefined || !dynamicModel) throw new Error('Unknown CAD instance.');
    const material = cadMaterial(Number.parseInt(color.slice(1), 16));
    // Scene instance materials belong exclusively to our dynamic model. Source
    // SVF object IDs and source-model theming are never used here.
    if (dynamicModel.getInstances().setMaterial(id, material) === false)
      throw new Error('The Viewer rejected the CAD material.');
    colors.set(componentId, color);
    materials.set(componentId, material);
    applyPeek(componentId);
    viewer.refresh(true);
  }

  function setVisibility(componentId, visible) {
    const id = registry.get(componentId);
    if (typeof visible !== 'boolean') throw new Error('Invalid CAD visibility.');
    if (disposed || id === undefined || !dynamicModel) throw new Error('Unknown CAD instance.');
    tree.flush();
    // The owned tree leaf keeps browser state and fragment visibility consistent.
    const objectId = tree.objectId(componentId);
    dynamicModel.getObjectTree().setNodeHidden(objectId, !visible);
    dynamicModel.setVisibility(id, visible);
    if (routeFilter !== null) applyRouteVisibility(componentId);
    viewer.refresh(true);
  }

  // Keep native tree flags as the user's baseline while route focus temporarily
  // suppresses owned fragments. Clearing focus must preserve prior hiding.
  function applyRouteVisibility(componentId) {
    tree.flush();
    const objectTree = dynamicModel.getObjectTree();
    let objectId = tree.objectId(componentId), visible = true;
    const seen = new Set();
    while (objectId != null && !seen.has(objectId)) {
      seen.add(objectId);
      if (objectTree.isNodeHidden(objectId) || objectTree.isNodeOff?.(objectId)) visible = false;
      if (objectId === objectTree.getRootId()) break;
      objectId = objectTree.getNodeParentId(objectId);
    }
    if (routeFilter !== null && !routeFilter.has(routeKey(routeNames.get(componentId) ?? properties.get(componentId)?.route?.name))) visible = false;
    dynamicModel.setVisibility(registry.get(componentId), visible);
  }

  function setRouteVisibility(routeNames) {
    if (routeNames !== null && (!Array.isArray(routeNames) || !routeNames.every(name => typeof name === 'string')))
      throw new Error('Invalid CAD route visibility.');
    if (disposed) throw new Error('CAD scene is disposed.');
    routeFilter = routeNames === null ? null : new Set(routeNames.map(routeKey));
    // Retain desired state after a partial SDK failure so Clear can retry and
    // asynchronously arriving geometry obeys the current focus.
    let failure;
    for (const componentId of registry.keys()) {
      try { applyRouteVisibility(componentId); } catch (error) { failure ??= error; }
    }
    viewer.refresh(true);
    if (failure) throw failure;
  }

  function setRoute(componentId, routeName) {
    if (disposed || !registry.has(componentId) || !dynamicModel) throw new Error('Unknown CAD instance.');
    if (typeof routeName !== 'string' || !routeName.trim() || routeName.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(routeName))
      throw new Error('Invalid CAD route membership.');
    routeNames.set(componentId, routeName);
    if (routeFilter !== null) applyRouteVisibility(componentId);
    viewer.refresh(true);
  }

  function validateTray(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || new Set(ids).size !== ids.length || ids.some(id => !registry.has(id))) throw new Error('Unknown CAD tray.');
  }
  function applyPeek(id) {
    const material = materials.get(id); if (!material) return;
    const highlighted = peekIds?.has(id) === true;
    const faded = peekIds !== null && !highlighted;
    if (highlighted) {
      material.color.setHex(TRAY_HIGHLIGHT_RGB);
      tintedMaterials.add(material);
    } else if (tintedMaterials.has(material)) {
      const savedColor = colors.get(id);
      material.color.setHex(savedColor == null ? defaultColor : Number.parseInt(savedColor.slice(1), 16));
      tintedMaterials.delete(material);
    }
    Object.assign(material, { opacity: faded ? 0.025 : 1, transparent: faded, depthWrite: !faded, needsUpdate: true });
  }
  function setTrayPeek(ids) {
    if (ids !== null) validateTray(ids);
    tree?.flush();
    if (ids !== null && peekIds === null) {
      peekVisibility = new Map([...registry.keys()].map(id => [id, !dynamicModel.getObjectTree().isNodeHidden(tree.objectId(id))]));
    }
    peekIds = ids === null ? null : new Set(ids);
    for (const id of registry.keys()) {
      applyPeek(id);
      if (peekIds?.has(id)) setVisibility(id, true);
      else if (ids === null && peekVisibility.has(id)) setVisibility(id, peekVisibility.get(id));
    }
    if (ids === null) peekVisibility.clear();
    viewer.refresh(true);
  }
  function focusTray(ids) { validateTray(ids); tree.flush(); viewer.fitToView(ids.map(id => tree.objectId(id)), dynamicModel); }
  function focus(componentId) {
    const id = registry.get(componentId);
    if (disposed || id === undefined || !dynamicModel) throw new Error('Unknown CAD instance.');
    tree.flush();
    const objectId = tree.objectId(componentId);
    viewer.fitToView([objectId], dynamicModel);
    viewer.select?.([objectId], dynamicModel);
  }

  function assignedTo(model, objectId) {
    if (model !== sourceModel) return undefined;
    const sourceTree = model.getInstanceTree?.();
    const seen = new Set();
    // A selected member inherits its closest assigned Model tree ancestor.
    while (Number.isSafeInteger(objectId) && objectId >= 0 && !seen.has(objectId)) {
      if (sourceAssignments.has(objectId)) return sourceAssignments.get(objectId);
      if (!sourceTree || seen.size >= 256) return undefined;
      seen.add(objectId);
      objectId = sourceTree.getNodeParentId(objectId);
    }
    return undefined;
  }

  function ensurePropertyPanel() {
    if (!propertyPanel)
      propertyPanel = installCadPropertyPanel(viewer, av, (model, instanceId) => {
        if (model !== dynamicModel) return undefined;
        return tree.lookup(instanceId, properties);
      }, assignedTo);
  }

  function setSourceTrayAssignments(assignments) {
    if (disposed) throw new Error('CAD scene is disposed.');
    const next = new Map();
    for (const { name, objectIds } of assignments)
      for (const id of objectIds) next.set(id, name);
    sourceAssignments = next;
    ensurePropertyPanel();
    propertyPanel.refresh();
  }

  function setProperties(componentId, metadata, route) {
    if (disposed || !registry.has(componentId) || !dynamicModel)
      throw new Error('Unknown CAD instance.');
    if (!validateCadProperties(componentId, metadata, route))
      throw new Error('Invalid CAD properties.');
    properties.set(componentId, {
      metadata: structuredClone(metadata),
      route: structuredClone(route),
      positionMm: positions.get(componentId),
    });
    tree.setProperties(componentId, properties.get(componentId));
    if (routeFilter !== null) applyRouteVisibility(componentId);
    ensurePropertyPanel();
    propertyPanel.refresh();
  }

  return {
    resolveHit(hit) {
      if (disposed || !dynamicModel || hit?.model !== dynamicModel) return undefined;
      for (const componentId of registry.keys())
        if (tree.objectId(componentId) === hit.dbId) return componentId;
      return undefined;
    },
    add,
    update,
    remove,
    focus,
    validateTray, setTrayPeek, focusTray,
    setColor,
    setVisibility,
    setRouteVisibility,
    setRoute,
    setProperties,
    setSourceTrayAssignments,
    dispose() {
      disposed = true;
      registry.clear();
      materials.clear(); peekVisibility.clear(); peekIds = null;
      sourceAssignments.clear();
      colors.clear();
      properties.clear();
      routeNames.clear();
      positions.clear();
      propertyPanel?.dispose();
      propertyPanel = undefined;
      tree?.dispose();
      tree = undefined;
      releaseDynamicModel();
    },
  };
}
