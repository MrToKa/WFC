import type { UserRole } from '../models/user.js';

// Only current, server-resolved roles belong here. A JWT claim is not a role lookup.
const globalRules = {
  'admin.manage': ['admin'],
  'projects.list': ['admin', 'engineer', 'technician', 'basic'],
  'projects.create': ['admin'],
  'catalog.read': ['admin', 'engineer'],
  'catalog.write': ['admin'],
  'assistant.page': ['admin', 'engineer', 'technician', 'basic'],
} as const satisfies Record<string, readonly UserRole[]>;

export type GlobalPermission = keyof typeof globalRules;
export function canGlobal(role: UserRole | undefined, permission: GlobalPermission): boolean {
  if (!role || typeof permission !== 'string' || !Object.hasOwn(globalRules, permission))
    return false;
  const roles: readonly UserRole[] = globalRules[permission];
  return roles.includes(role);
}

type Scope = 'any' | 'assigned' | 'deny';
const grants = {
  read: { admin: 'any', engineer: 'any', technician: 'assigned', basic: 'assigned' },
  transfer: { admin: 'any', engineer: 'any', technician: 'assigned', basic: 'deny' },
  engineering: { admin: 'any', engineer: 'any', technician: 'deny', basic: 'deny' },
  edit: { admin: 'any', engineer: 'assigned', technician: 'deny', basic: 'deny' },
  assistantRead: { admin: 'any', engineer: 'assigned', technician: 'assigned', basic: 'deny' },
  admin: { admin: 'any', engineer: 'deny', technician: 'deny', basic: 'deny' },
} as const satisfies Record<string, Record<UserRole, Scope>>;

// The same named operation is used by HTTP handlers and by services rechecking live authority.
const projectRules = {
  'projects.read': 'read',
  'projects.overview': 'read',
  'projects.templates': 'engineering',
  'projects.update': 'edit',
  'projects.delete': 'edit',
  'projects.clear': 'edit',
  'cables.read': 'read',
  'cables.details': 'read',
  'cables.history': 'read',
  'cables.changeLog': 'edit',
  'cables.create': 'edit',
  'cables.update': 'edit',
  'cables.delete': 'edit',
  'cables.materials': 'edit',
  'cables.import': 'edit',
  'cables.template': 'edit',
  'cables.export': 'transfer',
  'reports.read': 'engineering',
  'reports.generate': 'engineering',
  'reports.pilot': 'admin',
  'cableTypes.read': 'read',
  'cableTypes.update': 'edit',
  'cableTypes.export': 'transfer',
  'trays.read': 'read',
  'trays.update': 'edit',
  'trays.export': 'transfer',
  'drawings.read': 'read',
  'drawings.update': 'edit',
  'roxtec.read': 'read',
  'roxtec.update': 'edit',
  'changes.read': 'engineering',
  'changes.update': 'edit',
  'files.read': 'transfer',
  'files.download': 'transfer',
  'files.upload': 'edit',
  'files.delete': 'edit',
  'models.view': 'read',
  'models.import': 'edit',
  'models.select': 'edit',
  'models.download': 'admin',
  'assistant.read': 'assistantRead',
  'assistant.use': 'edit',
  'assistant.applyChanges': 'edit',
  'assistant.configure': 'edit',
  'assistant.automatic': 'admin',
  'cad.publish': 'admin',
  'cad.read': 'edit',
  'cad.update': 'edit',
  'pathfinder.manage': 'admin',
} as const satisfies Record<string, keyof typeof grants>;

export type ProjectPermission = keyof typeof projectRules;
export const projectPermissions = Object.freeze(Object.keys(projectRules) as ProjectPermission[]);

export function projectScope(role: UserRole | undefined, permission: ProjectPermission): Scope {
  if (
    typeof role !== 'string' ||
    typeof permission !== 'string' ||
    !Object.hasOwn(projectRules, permission)
  )
    return 'deny';
  const rule = grants[projectRules[permission]];
  return Object.hasOwn(rule, role) ? rule[role] : 'deny';
}

// Assignment is the result of a lookup for this exact user/project pair.
// Do not cache this object across requests, job steps, or changes of project.
export interface ProjectAuthority {
  readonly role: UserRole;
  readonly projectId: string;
  readonly assigned: boolean;
}

export function canProject(authority: ProjectAuthority, permission: ProjectPermission): boolean {
  if (!authority?.projectId) return false;
  const scope = projectScope(authority.role, permission);
  return scope === 'any' || (scope === 'assigned' && authority.assigned === true);
}
