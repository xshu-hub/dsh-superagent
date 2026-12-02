/** Typed Kanban board routes (`board` and read-only `ticket` detail) with sessionStorage location history. */
import type { T } from './text.ts'

export type Route =
  | { page: 'board'; id?: undefined }
  | { page: 'memory'; id?: undefined }
  | { page: 'ticket'; id: string }

export const HOME: Route = { page: 'board' }

export const routeLabel = (t: T, route: Route): string =>
  route.page === 'ticket' ? t('term.ticket') : route.page === 'memory' ? t('memoryPanel') : t('boardTitle')

/** Validate and normalize a stored route, falling back to `undefined` for legacy or removed pages. */
export function parseRoute(value: unknown): Route | undefined {
  const { page, id } = (value ?? {}) as { page?: unknown; id?: unknown }
  const record = typeof id === 'string' && id ? id : undefined
  if (page === 'board') return { page: 'board' }
  if (page === 'memory') return { page: 'memory' }
  if ((page === 'ticket' || page === 'execution') && record) return { page: 'ticket', id: record }
  return undefined
}

const ROUTE_KEY = 'dsh-superagent/route'
export interface Location { route: Route; stack: Route[] }

export function initialLocation(): Location {
  try {
    const stored = JSON.parse(sessionStorage.getItem(ROUTE_KEY) ?? 'null') as { route?: unknown; stack?: unknown } | null
    const route = parseRoute(stored?.route)
    const stack = Array.isArray(stored?.stack) ? stored.stack as unknown[] : []
    if (route) return { route, stack: stack.flatMap(item => parseRoute(item) ?? []) }
  } catch (error) {
    void error
  }
  return { route: HOME, stack: [] }
}

export function remember(location: Location): void {
  try { sessionStorage.setItem(ROUTE_KEY, JSON.stringify(location)) } catch (failure) { void failure }
}
