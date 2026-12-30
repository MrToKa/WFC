import { request, ApiError, getApiBaseUrl, uploadExcelFile } from './http';
import type { CableRoutingImportOptions, CableRoutingImportSummary } from '../../shared/cableRoutingImport';
import type { CableListColumnId } from './cableListPreferences';
import type {
  CableType,
  Cable,
  CableMtoOption,
  CableReportSummary,
  CableVersion,
  CableDetails,
  CableMaterial,
  CableMaterialInput,
  CableMaterialSyncSummary,
  CableTypeDefaultMaterial,
  CableTypeDefaultMaterialMutationResult,
  ProjectChangeLogEntry,
  CableTypeDefaultMaterialUpdateInput,
  CableTypeDefaultMaterialInput,
  CableTypeDetails,
  CableTypeInput,
  CableInput,
  CableImportSummary,
  CableSortColumn,
  CableSortDirection,
} from './types';

export async function fetchCableTypes(projectId: string, signal?: AbortSignal): Promise<{ cableTypes: CableType[] }> {
  return request<{ cableTypes: CableType[] }>(`/api/projects/${projectId}/cable-types`, {
    signal,
    method: 'GET',
  });
}

export async function createCableType(
  token: string,
  projectId: string,
  data: CableTypeInput,
): Promise<{ cableType: CableType }> {
  return request<{ cableType: CableType }>(`/api/projects/${projectId}/cable-types`, {
    method: 'POST',
    token,
    body: data,
  });
}

export async function updateCableType(
  token: string,
  projectId: string,
  cableTypeId: string,
  data: Partial<CableTypeInput>,
): Promise<{ cableType: CableType }> {
  return request<{ cableType: CableType }>(
    `/api/projects/${projectId}/cable-types/${cableTypeId}`,
    {
      method: 'PATCH',
      token,
      body: data,
    },
  );
}

export async function deleteCableType(
  token: string,
  projectId: string,
  cableTypeId: string,
): Promise<void> {
  await request<void>(`/api/projects/${projectId}/cable-types/${cableTypeId}?onlyIfUnused=true`, {
    method: 'DELETE',
    token,
  });
}

export async function importCableTypes(
  token: string,
  projectId: string,
  file: File,
): Promise<{ summary: CableImportSummary; cableTypes: CableType[] }> {
  return uploadExcelFile(
    `/api/projects/${projectId}/cable-types/import`,
    token,
    file,
    'Failed to import cable types',
  );
}

export async function exportCableTypes(token: string, projectId: string): Promise<Blob> {
  const response = await fetch(`${getApiBaseUrl()}/api/projects/${projectId}/cable-types/export`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let payload: unknown = null;

    try {
      payload = await response.json();
    } catch {
      // ignore parse error
    }

    const errorPayload =
      payload && typeof payload === 'object' && 'error' in payload
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload as any).error
        : 'Failed to export cable types';

    throw new ApiError(response.status, errorPayload);
  }

  return response.blob();
}

export async function getCableTypesTemplate(token: string, projectId: string): Promise<Blob> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/projects/${projectId}/cable-types/template`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (!response.ok) {
    let payload: unknown = null;

    try {
      payload = await response.json();
    } catch {
      // ignore parse error
    }

    const errorPayload =
      payload && typeof payload === 'object' && 'error' in payload
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload as any).error
        : 'Failed to get cable types template';

    throw new ApiError(response.status, errorPayload);
  }

  return response.blob();
}

export async function fetchCableTypeDetails(
  projectId: string,
  cableTypeId: string,
): Promise<CableTypeDetails> {
  return request<CableTypeDetails>(
    `/api/projects/${projectId}/cable-types/${cableTypeId}/details`,
    { method: 'GET' },
  );
}

export async function createCableTypeDefaultMaterial(
  token: string,
  projectId: string,
  cableTypeId: string,
  data: CableTypeDefaultMaterialInput,
  expectedRevision?: number,
): Promise<CableTypeDefaultMaterialMutationResult> {
  return request<CableTypeDefaultMaterialMutationResult>(
    `/api/projects/${projectId}/cable-types/${cableTypeId}/default-materials`,
    {
      method: 'POST',
      token,
      expectedRevision,
      body: data,
    },
  );
}

export async function updateCableTypeDefaultMaterial(
  token: string,
  projectId: string,
  cableTypeId: string,
  defaultMaterialId: string,
  data: CableTypeDefaultMaterialUpdateInput,
  expectedRevision?: number,
): Promise<CableTypeDefaultMaterialMutationResult> {
  return request<CableTypeDefaultMaterialMutationResult>(
    `/api/projects/${projectId}/cable-types/${cableTypeId}/default-materials/${defaultMaterialId}`,
    {
      method: 'PATCH',
      token,
      expectedRevision,
      body: data,
    },
  );
}

export async function deleteCableTypeDefaultMaterial(
  token: string,
  projectId: string,
  cableTypeId: string,
  defaultMaterialId: string,
  expectedRevision?: number,
): Promise<{ changeLogEntry: ProjectChangeLogEntry | null }> {
  return request<{ changeLogEntry: ProjectChangeLogEntry | null }>(
    `/api/projects/${projectId}/cable-types/${cableTypeId}/default-materials/${defaultMaterialId}`,
    {
      method: 'DELETE',
      token,
      expectedRevision,
    },
  );
}

export async function exportCableTypeDefaultMaterials(
  token: string,
  projectId: string,
  cableTypeId: string,
): Promise<Blob> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/projects/${projectId}/cable-types/${cableTypeId}/default-materials/export`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (!response.ok) {
    let payload: unknown = null;

    try {
      payload = await response.json();
    } catch {
      // ignore parse error
    }

    const errorPayload =
      payload && typeof payload === 'object' && 'error' in payload
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload as any).error
        : 'Failed to export default materials';

    throw new ApiError(response.status, errorPayload);
  }

  return response.blob();
}

export async function fetchCables(projectId: string, signal?: AbortSignal): Promise<{ cables: Cable[] }> {
  return request<{ cables: Cable[] }>(`/api/projects/${projectId}/cables`, { signal });
}

/** Read actual business values for a visible page, never a calculated proposal. */
export async function fetchCableRows(projectId: string, ids: readonly string[], signal?: AbortSignal): Promise<{ cables: Cable[] }> {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const normalized = ids.map(id => id.toLowerCase());
  if (!uuid.test(projectId) || ids.length < 1 || ids.length > 100 || normalized.some(id => !uuid.test(id)) || new Set(normalized).size !== ids.length)
    throw new ApiError(400, 'Choose between 1 and 100 distinct cable records.');
  return request<{ cables: Cable[] }>(`/api/projects/${projectId}/cables?${new URLSearchParams({ ids: normalized.join(',') })}`, { signal });
}

export async function fetchCableReportSummary(
  projectId: string,
  options?: {
    filterText?: string;
    criteria?: 'all' | 'tag' | 'typeName' | 'fromLocation' | 'toLocation' | 'routing' | 'delivery';
    mto?: CableMtoOption | null;
  },
): Promise<{ summary: CableReportSummary }> {
  const params = new URLSearchParams();
  const trimmedFilter = options?.filterText?.trim();

  if (trimmedFilter) {
    params.set('filter', trimmedFilter);
  }

  if (options?.criteria) {
    params.set('criteria', options.criteria);
  }

  if (options?.mto) {
    params.set('mto', options.mto);
  }

  const query = params.toString();

  return request<{ summary: CableReportSummary }>(
    `/api/projects/${projectId}/cables/report-summary${query ? `?${query}` : ''}`,
    {
      method: 'GET',
    },
  );
}

export async function fetchCableDetails(projectId: string, cableId: string): Promise<CableDetails> {
  return request<CableDetails>(`/api/projects/${projectId}/cables/${cableId}/details`, {
    method: 'GET',
  });
}

export async function fetchCableListHistory(projectId: string): Promise<{
  versions: CableVersion[];
  cables: { id: string; cableId: number; tag: string | null; changeLog: ProjectChangeLogEntry[] }[];
}> {
  return request(`/api/projects/${projectId}/cables/change-log`, { method: 'GET' });
}

export async function fetchCableVersions(
  projectId: string,
  cableId: string,
): Promise<{ versions: CableVersion[] }> {
  return request<{ versions: CableVersion[] }>(
    `/api/projects/${projectId}/cables/${cableId}/versions`,
    {
      method: 'GET',
    },
  );
}

export async function createCable(
  token: string,
  projectId: string,
  data: CableInput,
): Promise<{ cable: Cable }> {
  return request<{ cable: Cable }>(`/api/projects/${projectId}/cables`, {
    method: 'POST',
    token,
    body: data,
  });
}

export async function updateCable(
  token: string,
  projectId: string,
  cableId: string,
  data: Partial<CableInput>,
): Promise<{ cable: Cable }> {
  return request<{ cable: Cable }>(`/api/projects/${projectId}/cables/${cableId}`, {
    method: 'PATCH',
    token,
    body: data,
  });
}

export async function deleteCable(
  token: string,
  projectId: string,
  cableId: string,
): Promise<void> {
  await request<void>(`/api/projects/${projectId}/cables/${cableId}`, {
    method: 'DELETE',
    token,
  });
}

export async function createCableMaterial(
  token: string,
  projectId: string,
  cableId: string,
  data: CableMaterialInput,
): Promise<{ cableMaterial: CableMaterial; changeLogEntry?: ProjectChangeLogEntry | null }> {
  return request<{ cableMaterial: CableMaterial; changeLogEntry?: ProjectChangeLogEntry | null }>(
    `/api/projects/${projectId}/cables/${cableId}/materials`,
    {
      method: 'POST',
      token,
      body: data,
    },
  );
}

export async function updateCableMaterial(
  token: string,
  projectId: string,
  cableId: string,
  materialId: string,
  data: Partial<CableMaterialInput>,
): Promise<{ cableMaterial: CableMaterial; changeLogEntry?: ProjectChangeLogEntry | null }> {
  return request<{ cableMaterial: CableMaterial; changeLogEntry?: ProjectChangeLogEntry | null }>(
    `/api/projects/${projectId}/cables/${cableId}/materials/${materialId}`,
    {
      method: 'PATCH',
      token,
      body: data,
    },
  );
}

export async function deleteCableMaterial(
  token: string,
  projectId: string,
  cableId: string,
  materialId: string,
): Promise<{ changeLogEntry?: ProjectChangeLogEntry | null }> {
  return request<{ changeLogEntry?: ProjectChangeLogEntry | null }>(
    `/api/projects/${projectId}/cables/${cableId}/materials/${materialId}`,
    {
      method: 'DELETE',
      token,
    },
  );
}

export async function syncCableBaseMaterials(
  token: string,
  projectId: string,
  cableId: string,
): Promise<{
  changeLogEntry?: ProjectChangeLogEntry | null;
  cableMaterials: CableMaterial[];
  cableTypeDefaultMaterials: CableTypeDefaultMaterial[];
  summary: CableMaterialSyncSummary;
}> {
  return request<{
    changeLogEntry?: ProjectChangeLogEntry | null;
    cableMaterials: CableMaterial[];
    cableTypeDefaultMaterials: CableTypeDefaultMaterial[];
    summary: CableMaterialSyncSummary;
  }>(`/api/projects/${projectId}/cables/${cableId}/materials/sync-defaults`, {
    method: 'POST',
    token,
  });
}

export async function importCables(
  token: string,
  projectId: string,
  file: File,
  options: CableRoutingImportOptions = {},
): Promise<{ summary: CableRoutingImportSummary; cables: Cable[]; preview?: boolean; revisionDigest?: string }> {
  const params = new URLSearchParams();
  if (options.protectRouting) params.set('protectRouting', 'true');
  if (options.preview) params.set('preview', 'true');
  if (options.expectedRevisionDigest) params.set('expectedRevisionDigest', options.expectedRevisionDigest);
  return uploadExcelFile(
    `/api/projects/${projectId}/cables/import${params.size ? `?${params}` : ''}`,
    token,
    file,
    'Failed to import cables',
  );
}

export async function exportCables(
  token: string,
  projectId: string,
  options?: {
    filterText?: string;
    cableTypeId?: string;
    criteria?: 'all' | 'tag' | 'typeName' | 'fromLocation' | 'toLocation' | 'routing' | 'delivery';
    mto?: CableMtoOption | null;
    sortColumn?: CableSortColumn;
    sortDirection?: CableSortDirection;
    view?: 'list' | 'report' | 'change-tracker';
    columns?: CableListColumnId[];
  },
): Promise<Blob> {
  const params = new URLSearchParams();

  const trimmedFilter = options?.filterText?.trim();

  if (trimmedFilter) {
    params.set('filter', trimmedFilter);
  }

  if (options?.cableTypeId) {
    params.set('cableTypeId', options.cableTypeId);
  }

  if (options?.mto) {
    params.set('mto', options.mto);
  }

  if (options?.criteria) {
    params.set('criteria', options.criteria);
  }

  if (options?.sortColumn) {
    params.set('sortColumn', options.sortColumn);
  }

  if (options?.sortDirection) {
    params.set('sortDirection', options.sortDirection);
  }

  if (options?.view) {
    params.set('view', options.view);
  }

  if (options?.columns) {
    params.set('columns', options.columns.join(','));
  }

  const query = params.toString();
  const url = `${getApiBaseUrl()}/api/projects/${projectId}/cables/export${
    query ? `?${query}` : ''
  }`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let payload: unknown = null;

    try {
      payload = await response.json();
    } catch {
      // ignore parse error
    }

    const errorPayload =
      payload && typeof payload === 'object' && 'error' in payload
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload as any).error
        : 'Failed to export cables';

    throw new ApiError(response.status, errorPayload);
  }

  return response.blob();
}

export async function getCablesTemplate(
  token: string,
  projectId: string,
  view?: 'list' | 'report',
): Promise<Blob> {
  const params = new URLSearchParams();

  if (view) {
    params.set('view', view);
  }

  const query = params.toString();
  const url = `${getApiBaseUrl()}/api/projects/${projectId}/cables/template${
    query ? `?${query}` : ''
  }`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let payload: unknown = null;

    try {
      payload = await response.json();
    } catch {
      // ignore parse error
    }

    const errorPayload =
      payload && typeof payload === 'object' && 'error' in payload
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload as any).error
        : 'Failed to get cables template';

    throw new ApiError(response.status, errorPayload);
  }

  return response.blob();
}
