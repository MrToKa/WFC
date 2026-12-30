import { generateId } from '../utils/generateId';
import type { ApiErrorPayload, ExcelImportIssue, ExcelImportIssueGroup, ExcelImportSummary } from './types';
import { readStoredToken } from './session';

export class ApiError extends Error {
  conflict?: unknown;
  status: number;
  payload: ApiErrorPayload;
  templateId?: string;
  fileId?: string;
  issues?: ExcelImportIssue[];
  issueGroups?: ExcelImportIssueGroup[];
  totalIssues?: number;
  summary?: ExcelImportSummary;

  constructor(status: number, payload: ApiErrorPayload) {
    const message =
      typeof payload === 'string'
        ? payload
        : (payload.formErrors?.[0] ??
          Object.values(payload.fieldErrors ?? {}).find((messages) => messages.length)?.[0] ??
          'Request failed');
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

type RequestOptions = {
  expectedRevision?: number;
  signal?: AbortSignal;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string;
};

const resolveDefaultApiBaseUrl = (): string => {
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }

  if (typeof window !== 'undefined') {
    return window.location.origin;
  }

  return 'http://localhost:4000';
};

const API_BASE_URL = resolveDefaultApiBaseUrl().replace(/\/+$/, '');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const responseError = (status: number, payload: unknown, fallback: string): ApiError => {
  const error = isRecord(payload) ? payload.error : undefined;
  let errorPayload: ApiErrorPayload = fallback;

  if (typeof error === 'string' && error) {
    errorPayload = error;
  } else if (isRecord(error)) {
    const formErrors = Array.isArray(error.formErrors)
      ? error.formErrors.filter((message): message is string => typeof message === 'string')
      : [];
    const fieldErrors: Record<string, string[]> = {};
    if (isRecord(error.fieldErrors)) {
      for (const [field, messages] of Object.entries(error.fieldErrors)) {
        if (Array.isArray(messages)) {
          fieldErrors[field] = messages.filter(
            (message): message is string => typeof message === 'string',
          );
        }
      }
    }
    if (formErrors.length || Object.values(fieldErrors).some((messages) => messages.length)) {
      errorPayload = { formErrors, fieldErrors };
    }
  }

  const apiError = new ApiError(status, errorPayload);
  if (status === 409) apiError.conflict = payload;
  if (isRecord(payload)) {
    if (typeof payload.fileId === 'string') apiError.fileId = payload.fileId;
    if (typeof payload.templateId === 'string') apiError.templateId = payload.templateId;
    if (Array.isArray(payload.issues)) {
      apiError.issues = payload.issues.filter(
        (issue): issue is ExcelImportIssue =>
          isRecord(issue) &&
          typeof issue.row === 'number' &&
          Number.isInteger(issue.row) &&
          issue.row >= 1 &&
          typeof issue.column === 'string' &&
          typeof issue.message === 'string',
      );
    }
    if (Array.isArray(payload.issueGroups)) {
      apiError.issueGroups = payload.issueGroups.filter(
        (group): group is ExcelImportIssueGroup =>
          isRecord(group) &&
          typeof group.column === 'string' &&
          typeof group.message === 'string' &&
          typeof group.count === 'number' &&
          Number.isSafeInteger(group.count) &&
          group.count > 0,
      );
    }
    if (typeof payload.totalIssues === 'number' && Number.isInteger(payload.totalIssues)) {
      apiError.totalIssues = Math.max(payload.totalIssues, apiError.issues?.length ?? 0);
    }
    if (isRecord(payload.summary)) {
      const summary: ExcelImportSummary = {};
      for (const field of [
        'inserted',
        'created',
        'updated',
        'unchanged',
        'skipped',
        'imported',
        'importedPoints',
      ] as const) {
        const count = payload.summary[field];
        if (typeof count === 'number' && Number.isInteger(count) && count >= 0)
          summary[field] = count;
      }
      if (Object.keys(summary).length) apiError.summary = summary;
    }
  }
  return apiError;
};

const readJson = async (response: Response): Promise<unknown> => {
  if (response.status === 204 || response.status === 205) {
    return null;
  }
  try {
    return await response.json();
  } catch (error) {
    if (isRecord(error) && error.name === 'AbortError') throw error;
    // Preserve HTTP status for authorization and validation errors, even when a
    // proxy returns an empty or malformed response body.
    if (!response.ok) return null;
    throw new Error('Received invalid JSON response from API');
  }
};

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.expectedRevision !== undefined) {
    headers['If-Match'] = String(options.expectedRevision);
    headers['Idempotency-Key'] = generateId();
  }

  const form = options.body instanceof FormData ? options.body : undefined;
  if (!form && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const token = options.token ?? (path.startsWith('/api/auth/') ? null : readStoredToken());
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? 'GET',
    signal: options.signal,
    headers,
    body: form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  });

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = /\bapplication\/(?:[\w.-]+\+)?json\b/i.test(contentType);
  const payload = isJson ? await readJson(response) : null;

  if (!response.ok) {
    throw responseError(response.status, payload, 'Request failed');
  }

  return payload as T;
}

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export async function uploadFile<T>(
  path: string,
  token: string,
  file: File,
  fallback: string,
): Promise<T> {
  const formData = new FormData();
  formData.append('file', file);
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: formData,
  });
  const payload = await readJson(response);
  if (!response.ok) throw responseError(response.status, payload, fallback);
  return payload as T;
}

export async function uploadExcelFile<T>(
  path: string,
  token: string,
  file: File,
  fallback: string,
): Promise<T> {
  if (!/\.xlsx$/i.test(file.name)) {
    throw new ApiError(400, 'Select an Excel workbook saved as .xlsx.');
  }
  if (file.size === 0) {
    throw new ApiError(400, 'The selected file is empty. Save a workbook containing data.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new ApiError(413, 'The Excel workbook exceeds the 5 MB upload limit.');
  }
  return uploadFile<T>(path, token, file, fallback);
}

export async function downloadFile(
  path: string,
  token: string,
  fallback: string,
  signal?: AbortSignal,
): Promise<{ blob: Blob; contentType: string }> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw responseError(response.status, await readJson(response), fallback);
  }
  return {
    blob: await response.blob(),
    contentType: response.headers.get('content-type') ?? 'application/octet-stream',
  };
}
