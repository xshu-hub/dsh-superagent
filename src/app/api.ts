/** Type-only read-only task panel API contract between the web panel and host routes, imported by the panel without bundling host code. */
import type { StateView, TicketPageView } from './http.ts'
import type { SearchView, TicketFilterKey, TicketListView } from './views/tickets.ts'

export type TicketFilter = TicketFilterKey
interface Paged { offset?: number; limit?: number }

export interface Api {
  'GET state': { response: StateView }
  'GET search': { query: { q: string }; response: SearchView }
  'GET tickets': { query?: Paged & { state?: TicketFilter }; response: TicketListView }
  'GET tickets/:id': { response: TicketPageView }
}
type Path<K> = K extends `${string} ${infer P}` ? P : never
type Params<P> = P extends `${string}:${infer Name}/${infer Rest}` ? Record<Name, string> & Params<Rest>
  : P extends `${string}:${infer Name}` ? Record<Name, string> : unknown
export type RouteParams<K extends keyof Api> = Params<Path<K>>
export type ApiRequest<K extends keyof Api> = RouteParams<K> & Omit<Api[K], 'response'>
export type ApiResponse<K extends keyof Api> = Api[K]['response']
