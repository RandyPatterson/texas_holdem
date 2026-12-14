import type { ResultsResponse, TableInfoResponse, TableSettings } from '../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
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
