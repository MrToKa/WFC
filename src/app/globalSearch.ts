import { request } from '@/api/http';
import { listEquipment } from '@/api/equipment';
import { fetchProject } from '@/api/projects';
import { fetchTrays } from '@/api/trays';
import type { Cable, User } from '@/api/types';
import { canEditProject, canReadCatalogs } from '@/utils/permissions';

export type Scope = { user: User; token: string; projectId?: string };
type Action = { label: string; to: string };
export type Hit = {
  type: string;
  name: string;
  project?: string;
  terms?: string[];
  actions: Action[];
};

const open = (to: string, label = 'Open') => ({ to, label });
const tool = (name: string, to: string, project?: string): Hit => ({
  type: 'Tool',
  name,
  project,
  actions: [open(to)],
});

export function commonTools(user: User) {
  const tools = [tool('Projects', '/'), tool('Account', '/account')];
  if (canReadCatalogs(user))
    tools.push(
      tool('Materials', '/materials'),
      tool('Templates', '/templates'),
      tool('Reports Variables', '/reports-variables'),
    );
  if (user.isAdmin) tools.push(tool('Admin', '/admin'), tool('Model preparer', '/preparer'));
  return tools;
}

export function matches(hits: Hit[], query: string) {
  const q = query.normalize('NFC').trim().toLowerCase();
  if (!q)
    return hits
      .filter((hit) => hit.type === 'Tool')
      .sort((a, b) => Number(!!b.project) - Number(!!a.project));
  const ranked: { hit: Hit; rank: number }[] = [];
  for (const hit of hits) {
    const names = [hit.name, ...(hit.terms ?? [])].map((s) => s.normalize('NFC').toLowerCase());
    const rank = names.includes(q)
      ? 0
      : names.some((s) => s.startsWith(q))
        ? 1
        : names.some((s) => s.includes(q)) || hit.type.toLowerCase().includes(q)
          ? 2
          : 3;
    if (rank < 3) ranked.push({ hit, rank: rank * 2 + Number(!hit.project) });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || a.hit.name.localeCompare(b.hit.name))
    .map((item) => item.hit);
}

async function settleSources(sources: Promise<void>[]) {
  const results = await Promise.allSettled(sources);
  if (results.some((result) => result.status === 'rejected')) throw new Error('Incomplete search');
}

type Publish = (hits: Hit[]) => void;
export async function searchProject(
  { user, token, projectId }: Scope,
  signal: AbortSignal,
  publish: Publish,
) {
  if (!projectId) return;
  const { project } = await fetchProject(projectId, token, { compact: true, signal });
  if (signal.aborted) return;
  if (project.id !== projectId) throw new Error('Project mismatch');
  const label = [project.projectNumber, project.name].filter(Boolean).join(' · ');
  const root = '/projects/' + projectId;
  const locator = canEditProject(user, project, projectId) || user.role === 'technician';
  const tab = (name: string, key: string) => tool(name, root + '?tab=' + key, label);
  const tools = [
    tab('Overview', 'details'),
    tab('Equipment', 'equipment'),
    tab('Cable list', 'cable-list'),
    tab('Trays', 'trays'),
    tab('Routing builder', 'routings-viewer'),
    tab('Cable types', 'cables'),
    tab('Roxtec', 'roxtec'),
    tab('Project settings', 'settings'),
  ];
  if (locator) tools.push(tab('Locator', 'locator'));
  if (user.isAdmin) tools.push(tab('Path Finder', 'pathfinder'));
  if (canReadCatalogs(user) || user.role === 'technician') tools.push(tab('Files', 'files'));
  if (canReadCatalogs(user))
    tools.push(
      tab('Cable MTOs', 'cable-report'),
      tab('Change orders', 'change-orders'),
      tab('Internal NCRs', 'internal-ncrs'),
    );
  publish(tools);
  await settleSources([
    listEquipment(projectId, {}, { token, signal }).then(({ items }) => {
      if (signal.aborted) return;
      publish(items.filter(item => item.projectId === projectId && !item.archived).map(item => ({
        type: 'Equipment · ' + item.category[0].toUpperCase() + item.category.slice(1) + ' № ' + item.number,
        name: [item.tag, item.orderNo, item.element].filter(Boolean).join(' · '),
        terms: [item.tag, item.orderNo, String(item.number), item.element, item.description, item.manufacturer, item.model]
          .filter((term): term is string => !!term),
        project: label,
        actions: [open(root + '/equipment/' + encodeURIComponent(item.id), 'Details')],
      })));
    }),
    fetchTrays(projectId, { token, signal }).then(({ trays }) => {
      const hits: Hit[] = [];
      for (const tray of trays) {
        if (tray.projectId !== projectId) continue;
        const id = encodeURIComponent(tray.id);
        const to = root + '/trays/' + id;
        const actions = [open(to, 'Details')];
        if (user.isAdmin)
          actions.push(open(root + '?tab=pathfinder&focusTray=' + id, 'Show in 3D'));
        actions.push(
          open(to + '?section=cables', 'View cables'),
          open(to + '?section=cross-section', 'Cross-section'),
        );
        hits.push({ type: 'Tray', name: tray.name, project: label, actions });
      }
      publish(hits);
    }),
    request<{ cables: Cable[] }>('/api' + root + '/cables', { token, signal }).then(
      ({ cables }) => {
        const hits: Hit[] = [];
        const locations = new Map<string, string>();
        for (const cable of cables) {
          if (cable.projectId !== projectId) continue;
          hits.push({
            type: 'Cable',
            name: cable.tag?.trim() || String(cable.cableId),
            terms: [String(cable.cableId)],
            project: label,
            actions: [open(root + '/cables/' + encodeURIComponent(cable.id), 'Details')],
          });
          if (locator)
            for (const location of [cable.fromLocation, cable.toLocation])
              if (location?.trim()) {
                const key = location.normalize('NFC').trim().toUpperCase();
                if (!locations.has(key)) locations.set(key, location.trim());
              }
        }
        for (const location of locations.values())
          hits.push({
            type: 'Location',
            name: location,
            project: label,
            actions: [
              open(root + '?tab=locator&location=' + encodeURIComponent(location), 'Locator'),
            ],
          });
        publish(hits);
      },
    ),
  ]);
}

const materials = [
  ['cable-types', 'cableTypes', 'Cable type'],
  ['cable-installation-materials', 'cableInstallationMaterials', 'Cable installation'],
  ['tray-installation-materials', 'trayInstallationMaterials', 'Tray installation'],
  ['instruments', 'instruments', 'Instrument'],
  [
    'instrument-installation-materials',
    'instrumentInstallationMaterials',
    'Instrument installation',
  ],
  ['trays/all', 'trays', 'Tray'],
  ['supports/all', 'supports', 'Support'],
  ['load-curves/summary', 'loadCurves', 'Load curve'],
] as const;

type Material = {
  id: string;
  name?: string;
  type?: string;
  partNo?: string;
  orderNumber?: string;
  manufacturer?: string;
};
export async function searchCatalogs(
  { user, token }: Scope,
  signal: AbortSignal,
  publish: Publish,
) {
  if (!canReadCatalogs(user)) return;
  const options = { token, signal };
  await settleSources([
    ...materials.map(async ([path, key, kind]) => {
      const data = await request<Record<string, Material[]>>('/api/materials/' + path, options);
      publish(
        data[key].map((item) => ({
          type: 'Material · ' + kind,
          name: item.name || item.type || item.id,
          terms: [item.partNo, item.orderNumber, item.manufacturer].filter(
            (term): term is string => !!term,
          ),
          actions: [
            open('/materials/' + path.split('/')[0] + '/' + encodeURIComponent(item.id), 'Details'),
          ],
        })),
      );
    }),
    (async () => {
      const [{ definitions }, { getCatalog }] = await Promise.all([
        import('../../shared/reportVariables'),
        import('@/api/reportVariables'),
      ]);
      if (signal.aborted) return;
      const catalog = await getCatalog(token);
      publish(
        definitions(catalog.changes).map((item) => ({
          type: 'Variable',
          name: item.name,
          terms: [item.id, item.token, ...item.aliases],
          actions: [open('/reports-variables?variable=' + encodeURIComponent(item.id))],
        })),
      );
    })(),
  ]);
}
