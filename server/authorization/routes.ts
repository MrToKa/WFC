import type { ProjectPermission } from './policy.js';

// Paths relative to the project mount. Explicit verbs, no prefix grants for new modules.
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Route = [Method, ProjectPermission, ...string[]];
const routes: Route[] = [
  ['GET', 'projects.read', '/'],
  ['GET', 'projects.overview', '/overview'],
  ['PATCH', 'projects.update', '/'],
  ['DELETE', 'projects.delete', '/'],
  ['POST', 'projects.clear', '/clear-data'],
  ['GET', 'reports.pilot', '/gvl-stage5/report'],
  ['GET', 'cables.read', '/cables'],
  ['GET', 'cables.details', '/cables/:id/details', '/cables/:id/obstacle-links'],
  ['GET', 'cables.history', '/cables/:id/versions'],
  ['GET', 'cables.changeLog', '/cables/change-log'],
  ['POST', 'cables.create', '/cables'],
  ['PATCH', 'cables.update', '/cables/:id'],
  ['DELETE', 'cables.delete', '/cables/:id'],
  ['POST', 'cables.materials', '/cables/:id/materials', '/cables/:id/materials/sync-defaults'],
  ['PATCH', 'cables.materials', '/cables/:id/materials/:id'],
  ['DELETE', 'cables.materials', '/cables/:id/materials/:id'],
  ['POST', 'cables.import', '/cables/import'],
  ['GET', 'cables.template', '/cables/template'],
  ['GET', 'cables.export', '/cables/export'],
  ['GET', 'reports.read', '/cables/report-summary'],
  ['GET', 'cableTypes.read', '/cable-types', '/cable-types/:id/details'],
  ['GET', 'cableTypes.export', '/cable-types/export', '/cable-types/:id/default-materials/export'],
  ['GET', 'cableTypes.update', '/cable-types/template'],
  [
    'POST',
    'cableTypes.update',
    '/cable-types',
    '/cable-types/import',
    '/cable-types/:id/default-materials',
  ],
  ['PATCH', 'cableTypes.update', '/cable-types/:id', '/cable-types/:id/default-materials/:id'],
  ['DELETE', 'cableTypes.update', '/cable-types/:id', '/cable-types/:id/default-materials/:id'],
  [
    'GET',
    'trays.read',
    '/trays',
    '/trays/:id',
    '/trays/:uuid/auto-length',
    '/tray-data',
    '/tray-purposes',
  ],
  ['GET', 'drawings.read', '/trays/:uuid/drawing-snapshot', '/trays/:uuid/drawing-comparison'],
  ['GET', 'trays.update', '/trays/template', '/trays/:id/auto-length/capture-context'],
  [
    'POST',
    'trays.update',
    '/trays',
    '/trays/import',
    '/tray-purposes',
    '/trays/:id/auto-length/capture',
  ],
  ['PATCH', 'trays.update', '/trays/:id', '/tray-purposes'],
  ['DELETE', 'trays.update', '/trays/:id', '/tray-purposes'],
  ['POST', 'trays.export', '/trays/export'],
  ['GET', 'roxtec.read', '/roxtec', '/roxtec/:number'],
  ['POST', 'roxtec.update', '/roxtec'],
  ['PATCH', 'roxtec.update', '/roxtec/:number'],
  ['DELETE', 'roxtec.update', '/roxtec/:number'],
  ['GET', 'files.read', '/files', '/files/:id/versions'],
  ['GET', 'files.download', '/files/:id/download', '/files/:id/versions/:id/download'],
  ['POST', 'files.upload', '/files'],
  ['DELETE', 'files.delete', '/files/:id', '/files/:id/versions/:id'],
  [
    'GET',
    'models.view',
    '/model-versions',
    '/model-imports/:uuid',
    '/model-versions/:uuid/viewer-sessions/:uuid/descriptor',
    '/model-versions/:uuid/viewer-sessions/:uuid/resources/:resource',
  ],
  [
    'POST',
    'models.view',
    '/model-versions/:uuid/viewer-sessions',
    '/model-versions/:uuid/viewer-sessions/:uuid/renew',
  ],
  ['DELETE', 'models.view', '/model-versions/:uuid/viewer-sessions/:uuid'],
  ['GET', 'models.download', '/model-versions/:uuid/package'],
  ['GET', 'models.import', '/model-import-authorization'],
  ['POST', 'models.import', '/model-imports'],
  ['PATCH', 'models.select', '/active-model'],
  ['GET', 'assistant.read', '/assistant', '/assistant/jobs/:id/source/:number'],
  ['PUT', 'assistant.configure', '/assistant/rules'],
  [
    'POST',
    'assistant.use',
    '/assistant/jobs',
    '/assistant/jobs/:id/resume',
    '/assistant/jobs/:id/recheck',
  ],
  ['POST', 'assistant.applyChanges', '/assistant/jobs/:id/apply'],
];
for (const section of ['/change-orders', '/internal-ncrs']) {
  routes.push(
    ['GET', 'changes.read', section, section + '/:id', section + '/:id/export'],
    [
      'POST',
      'changes.update',
      section,
      section + '/:id/materials/preview',
      section + '/:id/items',
      section + '/:id/items/:id/duplicate',
    ],
    ['PUT', 'changes.update', section + '/:id/materials', section + '/:id/items/order'],
    ['PATCH', 'changes.update', section + '/:id', section + '/:id/items/:id'],
    ['DELETE', 'changes.update', section + '/:id', section + '/:id/items/:id'],
  );
}
const design = '/cad-design/designs/:id';
const route = design + '/routes/:id';
routes.push(
  [
    'GET',
    'cad.publish',
    route + '/attachment-options',
    route + '/auto-attachments',
    route + '/associate-tray',
  ],
  [
    'POST',
    'cad.publish',
    route + '/publish',
    route + '/associate-tray',
    route + '/align',
    route + '/trays-list',
    route + '/substitute-step',
    design + '/prepare-network',
    route + '/withdraw',
    route + '/auto-connect',
    route + '/revision/preview',
    route + '/revision/publish',
  ],
  [
    'GET',
    'cad.read',
    '/cad-design/catalog',
    '/cad-design/catalog/:id/mesh',
    '/cad-design/catalog/:id/ports',
    '/cad-design/designs',
    ...[
      '/instances',
      '/instances/:id/mesh',
      '/materials.csv',
      '/assembly.step',
      '/connections',
      '/routes',
      '/placement-targets',
    ].map((p) => design + p),
  ],
  [
    'POST',
    'cad.update',
    '/cad-design/catalog',
    '/cad-design/designs',
    ...[
      '/instances',
      '/instances/:id/replace',
      '/connections',
      '/translate-selection',
      '/synchronize-trays',
      '/routes',
    ].map((p) => design + p),
    ...['/revision', '/sections'].map((p) => route + p),
  ],
  ['PATCH', 'cad.update', design + '/instances/:id', route],
  [
    'DELETE',
    'cad.update',
    design + '/instances/:id',
    design + '/connections/:id',
    route,
    route + '/revision',
  ],
);
const pf: Partial<Record<Method, string[]>> = {
  GET: [
    'authorization',
    'cable-workflow',
    'cable-workflow/:id',
    'cable-workflow/:id/saved-path',
    'location-impacts',
    'location-impacts/:id',
    'initial-fill-progress/:id',
    'state',
    'revision-results/admissions',
    'revision-results/admissions/:id/cables',
    'revision-results/admissions/:id/cables/:id',
    'jobs/bulk-submission',
    'jobs/latest-bulk-submission',
    'jobs/:id',
    'proposals/:id',
    'lookups/:id',
    'previews/:id',
  ],
  POST: [
    'locations',
    'artifacts',
    'match',
    'jobs',
    'proposals/:id/review',
    'proposals/:id/apply',
    'proposals/:id/close-pending-apply',
    'lookups/plan',
    'lookups',
    'previews',
  ],
  PUT: ['locations/:id/binding', 'locations/:id'],
  DELETE: ['jobs/:id'],
};
for (const [method, paths] of Object.entries(pf))
  routes.push([method as Method, 'pathfinder.manage', ...paths.map((p) => '/pathfinder/' + p)]);

const segments = new Map([
  [':id', '[0-9a-f-]+'],
  [':uuid', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'],
  [':number', '[0-9]+'],
  [':resource', '.+'],
]);
const matchers = routes.flatMap(([method, permission, ...paths]) =>
  paths.map((path) => {
    const pattern = path
      .split('/')
      .map((s) => segments.get(s) ?? s.replaceAll('.', '\\.'))
      .join('/');
    return {
      method,
      permission,
      pattern: new RegExp('^' + pattern + (path === '/' ? '' : '/?') + '$', 'i'),
    };
  }),
);
export function projectOperation(
  method: string,
  path: string,
  view?: unknown,
): ProjectPermission | undefined {
  const verb = method === 'HEAD' ? 'GET' : method;
  const operation = matchers.find((m) => m.method === verb && m.pattern.test(path))?.permission;
  if (
    operation === 'cables.export' &&
    view !== undefined &&
    (typeof view !== 'string' || !['list', 'change-tracker'].includes(view.toLowerCase()))
  )
    return 'reports.generate';
  return operation;
}
