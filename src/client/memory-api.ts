import type { MemoryPanelStore } from '../app/memory-panel.ts'

export type MemorySnapshot = ReturnType<MemoryPanelStore['list']>
export type MemoryEntry = MemorySnapshot['entries'][number]
export type MemoryWorkspace = MemorySnapshot['workspaces'][number]
const endpoint = '/orchestrator/api/memory'

/** Preserve HTTP status so the memory tabs can give localized recovery instructions. */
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
  return request<MemorySnapshot>(workspaceId ? endpoint + '?' + new URLSearchParams({ workspaceId }) : endpoint, { signal })
}

export function loadEvidence(workspaceId: string | null, session: string, message: string, signal: AbortSignal) {
  const params = new URLSearchParams({ session, message })
  if (workspaceId) params.set('workspaceId', workspaceId)
  return request<{ excerpt: string; options: string }>(endpoint + '?' + params, { signal })
}

export async function changeMemory(
  workspaceId: string | null,
  entry: Pick<MemoryEntry, 'scope' | 'dimension' | 'condition' | 'version'>,
  operation: 'correct' | 'forget',
  value?: string,
) {
  const { scope, dimension, condition, version } = entry
  await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId, scope, dimension, condition, version, operation, ...(value !== undefined ? { value } : {}) }),
  })
}

export async function createMemory(input: {
  workspaceId: string | null
  scope: 'personal' | 'project'
  dimension?: MemoryEntry['dimension']
  condition?: string
  value: string
}) {
  await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      scope: input.scope,
      operation: 'create',
      ...(input.dimension ? { dimension: input.dimension } : {}),
      ...(input.condition?.trim() ? { condition: input.condition.trim() } : {}),
      value: input.value.trim(),
    }),
  })
}

export async function toggleMemoryLearning(input: {
  workspaceId: string | null
  scope: 'personal' | 'project'
  operation: 'pause' | 'resume'
  dimension?: MemoryEntry['dimension']
}) {
  await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      scope: input.scope,
      operation: input.operation,
      ...(input.dimension ? { dimension: input.dimension } : {}),
    }),
  })
}
