/** Typed single-layer primary Tab routes (`board`, `project`, `personal`) with sessionStorage persistence. */
import type { T } from './text.ts'

export type PrimaryTab = 'board' | 'project' | 'personal'
export type Route = { page: PrimaryTab }

export const HOME: Route = { page: 'board' }

export const routeLabel = (t: T, route: Route): string =>
  route.page === 'project' ? t('tabProjectMemory') : route.page === 'personal' ? t('tabPersonalProfile') : t('tabBoard')

/** Validate and normalize a stored route, mapping legacy memory routes and ignoring removed sub-pages. */
export function parseRoute(value: unknown): Route | undefined {
  const { page } = (value ?? {}) as { page?: unknown }
  if (page === 'board' || page === 'project' || page === 'personal') return { page }
  if (page === 'memory') return { page: 'project' }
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
