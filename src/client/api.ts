import type { AdminSession, AdminTablesResponse, OpenTablesResponse, ResultsResponse, TableInfoResponse, TableSettings } from '../shared/types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  session: () => request<AdminSession>('/api/auth/session'),
  login: (username: string, password: string) =>
    request<AdminSession>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request<AdminSession>('/api/auth/logout', { method: 'POST', body: '{}' }),
  adminTables: () => request<AdminTablesResponse>('/api/admin/tables'),
  openTables: () => request<OpenTablesResponse>('/api/tables'),
  /** Resolves on 204 No Content (request() tolerates an empty body). */
  deleteTable: (invite: string) =>
    request<unknown>(`/api/admin/tables/${encodeURIComponent(invite)}`, { method: 'DELETE', body: '{}' }).then(() => undefined),
  createTable: (hostName: string, settings: TableSettings) =>
    request<{ inviteId: string }>('/api/tables', { method: 'POST', body: JSON.stringify({ hostName, ...settings }) }),
  tableInfo: (invite: string) => request<TableInfoResponse>(`/api/tables/${encodeURIComponent(invite)}`),
  join: (invite: string, name: string) =>
    request<{ ok: true }>(`/api/tables/${encodeURIComponent(invite)}/join`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  results: (invite: string) => request<ResultsResponse>(`/api/tables/${encodeURIComponent(invite)}/results`),
};

/** Random command id; works in insecure contexts where crypto.randomUUID is unavailable. */
export function newCommandId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
