import type { MemoryPanelStore } from '../app/memory-panel.ts'

type Snapshot = ReturnType<MemoryPanelStore['list']>
export type MemoryEntry = Snapshot['entries'][number]
const endpoint = '/orchestrator/api/memory'

/** Preserve HTTP status so the memory panel can give localized recovery instructions. */
export class MemoryApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(detail)
  }
}
async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'x-orchestrator-request': '1', ...init.headers },
  })
  const body = await response.json()
  if (!response.ok) throw new MemoryApiError(response.status, body.error || `HTTP ${response.status}`)
  return body as T
}
export function loadMemories(workspaceId: string | null, signal?: AbortSignal) {
  return request<Snapshot>(workspaceId ? endpoint + '?' + new URLSearchParams({ workspaceId }) : endpoint, { signal })
}
export function loadEvidence(workspaceId: string | null, session: string, message: string, signal: AbortSignal) {
  const params = new URLSearchParams({ session, message })
  if (workspaceId) params.set('workspaceId', workspaceId)
  return request<{ excerpt: string; options: string }>(endpoint + '?' + params, { signal })
}
export async function changeMemory(
  workspaceId: string | null,
  entry: MemoryEntry,
  operation: 'correct' | 'forget',
  value?: string,
) {
  const { scope, dimension, condition, version } = entry
  await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId, scope, dimension, condition, version, operation, value }),
  })
}
