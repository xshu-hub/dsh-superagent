/** Loopback-only read-only HTTP routes with same-origin enforcement for the task panel. */
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import type { Api, ApiResponse, RouteParams } from './api.ts'
import { SetupError, type SetupProblem } from '../setup.ts'
import { UserError, type Ticket } from '../core/index.ts'
import type { DshExecutor } from '../executor/dsh.ts'
import type { Commands } from '../infra/commands.ts'
import type { Health } from '../sources/host.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import type { Store } from './store.ts'
import type { LinkTarget, ViewHost } from './views/records.ts'
import type { Variable } from './execution-environment.ts'
import { inspectSessionTelemetry, inspectWorkspaceGit } from './views/telemetry.ts'
import { boardCounts, ticketDetail, ticketList, ticketSearch } from './views/tickets.ts'
import { MemoryPanelError, panelChange, type MemoryPanelStore } from './memory-panel.ts'

const TICKET_STATES = ['all', 'open', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'person', 'working', 'idle', 'ended'] as const

export interface HttpHost {
  readonly memoryPanel?: MemoryPanelStore
  readonly ctx?: Context
  readonly store: Store
  readonly sources: SourceRegistry
  readonly commands?: Pick<Commands, 'git'>
  readonly executor: Pick<DshExecutor, 'activeCount'> & Partial<Pick<DshExecutor, 'liveWorker' | 'inspectBackground'>>
  readonly health: Record<string, Health>
  readonly ready: Promise<void>
  readonly setupProblem?: SetupProblem | undefined
  configured(): boolean
  links(): LinkTarget
  ticketEnvironment(ticket: Ticket): Variable[]
}

/**
 * Represents a client-facing 400 or 404 error raised during route parsing or lookup.
 */
class RouteError extends Error { constructor(readonly status: 400 | 404, message: string) { super(message) } }

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(value))
}
export function sameOrigin(req: Pick<IncomingMessage, 'headers'>, port: number | undefined): boolean {
  if (port === undefined) return false
  const host = req.headers.host
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}` && host !== `[::1]:${port}`) return false
  return req.headers['x-orchestrator-request'] === '1' && (req.headers.origin === undefined || req.headers.origin === `http://${host}`)
}
function failure(error: unknown): [number, Record<string, unknown>] {
  if (error instanceof z.ZodError) {
    const issues = error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
    return [400, { error: `Invalid query: ${issues.map(issue => issue.path).join(', ')}`, issues }]
  }
  if (error instanceof SetupError) return [400, { error: error.message, setup: error.problem }]
  if (error instanceof RouteError) return [error.status, { error: error.message }]
  if (error instanceof MemoryPanelError) return [error.status, { error: error.message }]
  if (error instanceof UserError) return [error.missing ? 404 : 400, { error: error.message, code: error.code, values: error.values }]
  return [500, { error: error instanceof Error ? error.message : String(error) }]
}

const views = (runtime: HttpHost): ViewHost => ({
  store: runtime.store,
  sources: runtime.sources,
  links: runtime.links(),
  archivedRouter: id => runtime.ctx?.workspaceRegistry?.archivedSessionIds?.includes(id as SessionId) ?? false,
  ...(runtime.executor.liveWorker ? { liveWorker: (ticket: Ticket) => runtime.executor.liveWorker!(ticket) } : {}),
})

/** Build the `/orchestrator/api/state` read-only response consumed by the task panel. */
export function stateView(runtime: HttpHost) {
  return {
    setup: { problem: runtime.setupProblem ?? null },
    counts: boardCounts(views(runtime)),
    health: runtime.health,
  }
}
export type StateView = ReturnType<typeof stateView>

async function ticketPage(runtime: HttpHost, id: string) {
  const detail = ticketDetail(views(runtime), id)
  const ticket = runtime.store.tickets.get(id)
  if (!detail || !ticket) throw new RouteError(404, 'Ticket not found')
  const environment = runtime.configured() ? runtime.ticketEnvironment(ticket) : []
  const originPath = runtime.store.triggers.get(ticket.origin.triggerId)?.meta.workspacePath
  const directory = ticket.execution?.directory ?? ''
  const [git, backgroundTasks, telemetry] = await Promise.all([
    inspectWorkspaceGit(runtime.commands, directory || undefined),
    runtime.executor.inspectBackground
      ? runtime.executor.inspectBackground(ticket.id)
      : Promise.resolve({ jobs: [], subagents: [] }),
    inspectSessionTelemetry(runtime.ctx, detail.sessionId),
  ])
  return {
    ...detail,
    ...(telemetry.model && !detail.model ? { model: telemetry.model } : {}),
    environment,
    receipts: runtime.store.read.ticketReceipts(id).map(receipt => ({
      id: receipt.id, text: receipt.text, phase: receipt.status === 'sent' && !receipt.router ? 'historical' as const
        : receipt.status === 'pending' && receipt.router?.received ? 'received' as const : receipt.status,
    })),
    workspace: {
      originDirectory: typeof originPath === 'string' ? originPath : '',
      ...(ticket.execution?.target ? { targetDirectory: ticket.execution.target.path } : {}),
      ...(ticket.execution?.worktree ? { baseCommit: ticket.execution.worktree.baseCommit } : {}),
      directory,
      worktreeName: detail.worktreeName,
      git,
    },
    backgroundTasks,
    telemetry,
  }
}
export type TicketPageView = Awaited<ReturnType<typeof ticketPage>>

interface Input<K extends keyof Api> {
  params: RouteParams<K>; query: Record<string, string>
}
type Routes = { [K in keyof Api]: (input: Input<K>) => ApiResponse<K> | Promise<ApiResponse<K>> }
const offset = z.coerce.number().int().nonnegative().catch(0)
const limit = (fallback: number, max: number) => z.coerce.number().int().positive().catch(fallback).transform(value => Math.min(max, value))
const TicketsQuery = z.object({ state: z.enum(TICKET_STATES).catch('all'), offset, limit: limit(100, 1000) })

function routes(runtime: HttpHost): Routes {
  return {
    'GET state': () => stateView(runtime),
    'GET search': ({ query }) => ticketSearch(views(runtime), query.q ?? ''),
    'GET tickets': ({ query }) => {
      const { state, offset, limit } = TicketsQuery.parse(query)
      return ticketList(views(runtime), state, offset, limit)
    },
    'GET tickets/:id': ({ params }) => ticketPage(runtime, params.id),
  }
}
function decoded(segment: string): string {
  try { return decodeURIComponent(segment) } catch { throw new RouteError(400, 'A path segment has a malformed escape') }
}
function match(table: Routes, method: string, segments: string[]) {
  for (const [route, run] of Object.entries(table)) {
    const [verb, path] = route.split(' ') as [string, string]
    const pattern = path.split('/')
    if (verb !== method || pattern.length !== segments.length) continue
    const params: Record<string, string> = {}
    if (!pattern.every((part, index) => {
      if (!part.startsWith(':')) return part === segments[index]
      params[part.slice(1)] = decoded(segments[index]!)
      return true
    })) continue
    return { run, params }
  }
  return undefined
}

/** Registers the loopback-only read-only `/orchestrator/api` HTTP routes on the DSH webServer. */
export function registerHttp(ctx: Context, runtime: HttpHost): () => void {
  if (!isLoopbackHost(ctx.webServer.host)) throw new Error('Orchestrator panel requires a loopback Web server')
  const table = routes(runtime)
  return ctx.webServer.register({
    kind: 'prefix',
    path: '/orchestrator/api',
    handler: async (req, res) => {
      try {
        if (!sameOrigin(req, ctx.webServer.port)) { json(res, 403, { error: 'Same-origin panel request required' }); return }
        const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
        const segments = url.pathname.replace(/^\/orchestrator\/api\/?/, '').split('/').filter(Boolean)
        const method = req.method ?? 'GET'
        if (segments.length === 1 && segments[0] === 'memory' && runtime.memoryPanel) {
          const connection = ctx.get('connection')
          const admission = connection?.admit(req)
          if (!admission || 'rejection' in admission || admission.peer.id !== connection?.browserPeer.id) {
            json(res, admission && 'rejection' in admission ? admission.rejection : 403, { error: 'Authenticated local browser required.' }); return
          }
          await runtime.ready
          if (method === 'GET') {
            const id = url.searchParams.get('workspaceId'), session = url.searchParams.get('session')
            json(res, 200, session ? await runtime.memoryPanel.evidence(id, session, url.searchParams.get('message') ?? '') : runtime.memoryPanel.list(id))
            return
          }
          if (method === 'POST') {
            if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type']?.split(';')[0] !== 'application/json') {
              json(res, 403, { error: 'Same-origin JSON request required.' }); return
            }
            const chunks: Buffer[] = []
            let bytes = 0
            for await (const chunk of req) {
              const part = Buffer.from(chunk)
              bytes += part.length
              if (bytes > 8192) throw new MemoryPanelError(413, 'Request too large.')
              chunks.push(part)
            }
            let body: unknown
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new MemoryPanelError(400, 'Invalid JSON.') }
            json(res, 200, runtime.memoryPanel.change(panelChange.parse(body))); return
          }
        }
        if (method !== 'GET') { json(res, 404, { error: 'Route not found' }); return }
        const matched = match(table, method, segments)
        if (!matched) { json(res, 404, { error: 'Route not found' }); return }
        await runtime.ready.catch(() => {})
        json(res, 200, await matched.run({ params: matched.params as never, query: Object.fromEntries(url.searchParams) }))
      } catch (error) {
        const [status, payload] = failure(error)
        json(res, status, payload)
      }
    },
  })
}
