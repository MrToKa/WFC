// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { UserRole } from '../models/user.js';
import type { PublicCableWithAutoLength } from '../models/cable.js';
import { projectCableList } from './fields.js';
import {
  canProject,
  canGlobal,
  projectPermissions,
  type GlobalPermission,
  type ProjectPermission,
} from './policy.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const roles: UserRole[] = ['basic', 'technician', 'engineer', 'admin'];
// Independent expectations in Basic, Technician, Engineer, Admin order.
// '-' never, 'A' only the assigned project, '*' all projects.
const cases: Record<ProjectPermission, string> = {
  'projects.read': 'AA**',
  'projects.overview': 'AA**',
  'projects.templates': '--**',
  'projects.update': '--A*',
  'projects.delete': '--A*',
  'projects.clear': '--A*',
  'cables.read': 'AA**',
  'cables.details': 'AA**',
  'cables.history': 'AA**',
  'cables.changeLog': '--A*',
  'cables.create': '--A*',
  'cables.update': '--A*',
  'cables.delete': '--A*',
  'cables.materials': '--A*',
  'cables.import': '--A*',
  'cables.template': '--A*',
  'cables.export': '-A**',
  'cableTypes.read': 'AA**',
  'cableTypes.update': '--A*',
  'cableTypes.export': '-A**',
  'reports.read': '--**',
  'reports.generate': '--**',
  'reports.pilot': '---*',
  'trays.read': 'AA**',
  'trays.update': '--A*',
  'trays.export': '-A**',
  'drawings.read': 'AA**',
  'drawings.update': '--A*',
  'roxtec.read': 'AA**',
  'roxtec.update': '--A*',
  'changes.read': '--**',
  'changes.update': '--A*',
  'files.read': '-A**',
  'files.download': '-A**',
  'files.upload': '--A*',
  'files.delete': '--A*',
  'models.view': 'AA**',
  'models.import': '--A*',
  'models.select': '--A*',
  'models.download': '---*',
  'assistant.read': '-AA*',
  'assistant.use': '--A*',
  'assistant.applyChanges': '--A*',
  'assistant.configure': '--A*',
  'assistant.automatic': '---*',
  'cad.read': '--A*',
  'cad.update': '--A*',
  'cad.publish': '---*',
  'pathfinder.manage': '---*',
};
const globalCases: Record<GlobalPermission, string> = {
  'admin.manage': '---*',
  'projects.list': '****',
  'projects.create': '---*',
  'catalog.read': '--**',
  'catalog.write': '---*',
  'assistant.page': '****',
};
describe('live WFC role policy', () => {
  it.each(projectPermissions)('%s for each role with and without assignment', (operation) => {
    for (const [index, role] of roles.entries()) {
      for (const assigned of [true, false]) {
        const rule = cases[operation][index];
        expect(
          canProject({ role, projectId, assigned }, operation),
          role + ' assigned=' + assigned,
        ).toBe(rule === '*' || (rule === 'A' && assigned));
      }
    }
  });
  it.each(Object.keys(globalCases) as GlobalPermission[])(
    '%s uses explicit global roles',
    (operation) => {
      for (const [index, role] of roles.entries())
        expect(canGlobal(role, operation)).toBe(globalCases[operation][index] === '*');
      expect(canGlobal(undefined, operation)).toBe(false);
    },
  );
  it('denies absent projects, unknown roles, inherited keys and new actions even to admins', () => {
    const admin = { role: 'admin' as const, projectId, assigned: true };
    for (const value of ['constructor', '__proto__', 'future.read']) {
      expect(canProject(admin, value as ProjectPermission)).toBe(false);
      expect(canGlobal('admin', value as GlobalPermission)).toBe(false);
      expect(canProject({ ...admin, role: value as UserRole }, 'cables.read')).toBe(false);
    }
    expect(canProject({ ...admin, projectId: '' }, 'projects.read')).toBe(false);
  });
});
describe('cable list field boundary', () => {
  const viewer = { role: 'basic' as const, projectId, assigned: true };
  const cable = {
    projectId,
    tag: 'A',
    remarks: 'current',
    internal: 'hidden',
  } as unknown as PublicCableWithAutoLength;
  it('copies only declared fields, without mutating the source or adding absent values', () => {
    expect(projectCableList(viewer, [cable])).toEqual([
      { projectId, tag: 'A', remarks: 'current' },
    ]);
    expect(cable).toHaveProperty('internal');
  });
  it('does not disclose records after revocation or for another project', () => {
    expect(projectCableList(undefined, [cable])).toEqual([]);
    expect(projectCableList({ ...viewer, assigned: false }, [cable])).toEqual([]);
    expect(() => projectCableList(viewer, [cable, { ...cable, projectId: 'other' }])).toThrow(
      'outside authorized project',
    );
  });
});
