import { request } from './http';
import type {
  Project,
  MaterialTray,
  MaterialSupport,
  MaterialLoadCurve,
  ProjectCableLayoutInput,
  ProjectSupportOverridePayload,
  ProjectTrayPurposeTemplateSelection
} from './types';

export function fetchProjectTrayData(projectId: string, signal?: AbortSignal) {
  return request<{ trays: MaterialTray[]; supports: MaterialSupport[]; loadCurves: MaterialLoadCurve[] }>(
    `/api/projects/${projectId}/tray-data`,
    { signal },
  );
}

export async function fetchProjects(signal?: AbortSignal): Promise<{ projects: Project[] }> {
  return request<{ projects: Project[] }>('/api/projects', { method: 'GET', signal });
}

export async function fetchProject(
  projectId: string,
  token?: string,
  options: { signal?: AbortSignal; compact?: boolean } = {},
): Promise<{ project: Project }> {
  return request<{ project: Project }>(`/api/projects/${projectId}${options.compact ? '?compact=1' : ''}`, {
    method: 'GET',
    signal: options.signal,
    token
  });
}

export async function createProject(
  token: string,
  data: {
    projectNumber: string;
    name: string;
    customer: string;
    manager?: string | null;
    description?: string;
    connectionGap?: number;
    secondaryTrayLength?: number | null;
    supportDistance?: number | null;
    supportWeight?: number | null;
    additionalBendingPercent?: number;
    endConnectionLength?: number;
    trayLoadSafetyFactor?: number | null;
    supportDistances?: Record<string, ProjectSupportOverridePayload>;
    trayPurposeTemplates?: Record<string, ProjectTrayPurposeTemplateSelection>;
    cableLayout?: ProjectCableLayoutInput;
  }
): Promise<{ project: Project }> {
  return request<{ project: Project }>('/api/projects', {
    method: 'POST',
    token,
    body: data
  });
}

export async function updateProject(
  token: string,
  projectId: string,
  data: {
    projectNumber?: string;
    name?: string;
    customer?: string;
    manager?: string | null;
    description?: string;
    connectionGap?: number;
    secondaryTrayLength?: number | null;
    secondaryTriggerDistance?: number;
    supportDistance?: number | null;
    supportWeight?: number | null;
    additionalBendingPercent?: number;
    endConnectionLength?: number;
    trayLoadSafetyFactor?: number | null;
    supportDistances?: Record<string, ProjectSupportOverridePayload>;
    trayPurposeTemplates?: Record<string, ProjectTrayPurposeTemplateSelection>;
    cableLayout?: ProjectCableLayoutInput;
  },
  signal?: AbortSignal,
): Promise<{ project: Project }> {
  return request<{ project: Project }>(`/api/projects/${projectId}`, {
    method: 'PATCH',
    signal,
    token,
    body: data
  });
}

export async function deleteProject(
  token: string,
  projectId: string
): Promise<void> {
  await request<void>(`/api/projects/${projectId}`, {
    method: 'DELETE',
    token
  });
}

export async function clearProjectData(
  token: string,
  projectId: string,
  data: {
    cableTypes?: boolean;
    cables?: boolean;
    trays?: boolean;
  }
): Promise<{
  deleted: {
    cableTypes: number;
    cables: number;
    trays: number;
  };
}> {
  return request<{
    deleted: {
      cableTypes: number;
      cables: number;
      trays: number;
    };
  }>(`/api/projects/${projectId}/clear-data`, {
    method: 'POST',
    token,
    body: data
  });
}
