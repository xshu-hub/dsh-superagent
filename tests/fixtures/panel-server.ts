/**
 * Typed fake read-only task panel API server for UI tests. Implements every route in `src/app/api.ts` and records any
 * undeclared query parameter or body mismatch in `server.misuse`, which `usePanelServer` asserts is empty after each test.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest'
import type { Api, ApiResponse, RouteParams } from '../../src/app/api.ts'
import { deriveLaneAndStatus } from '../../src/app/views/records.ts'
import type { StateView, TicketPageView, TicketRow, TicketStage } from '../../src/client/api.ts'
import { SetupError, type SetupCode, type SetupProblem } from '../../src/setup.ts'
import type { Health } from '../../src/sources/host.ts'

type Actor = TicketPageView['mandate']['actor']
export function actor(source: string, id: string): Actor {
  if (!id) return { source, id }
  const name = source === 'dsh' && id === 'local' ? 'Local' : id
  return { source, id, name: { zh: name, en: name } }
}

type TicketFields = Omit<TicketRow, 'stage' | 'action' | 'lane' | 'displayStatus' | 'activity'> & Partial<Pick<TicketRow, 'lane' | 'displayStatus' | 'activity'>>
const BASE_TICKET = {
  id: 't1',
  number: 1,
  title: '修复回归',
  state: 'open' as const,
  originPreview: '修一下登录页回归',
  worktreeName: 'fix-regression-t1',
  strength: 'explicit' as const,
  ended: undefined,
  attention: undefined,
  assignments: 1,
  inputs: 2,
  undelivered: 0,
  deliveryError: undefined,
  sessionId: 'worker-t1',
  routerSessionId: 'router-1',
  routerAvailability: undefined,
  answerSession: undefined,
  routerTitle: '修复登录页回归',
  model: 'deepseek-account/deepseek-flash',
  background: { runningJobs: 0, runningSubagents: 0 },
  durationMs: 42_000,
  directory: '/w/t1',
  summary: 'working on it',
  createdAt: '2026-09-22T00:00:00Z',
  updatedAt: '2026-09-23T00:00:00Z',
  threads: [{ key: 'dsh:router-1', source: 'dsh', title: '修复登录页回归', facts: {} }],
} satisfies TicketFields

export function ticketSummary(fields: Partial<TicketFields> = {}, stage: TicketStage = { stage: 'working' }): TicketRow {
  const merged = { ...BASE_TICKET, ...fields }
  const derived = deriveLaneAndStatus({
    id: merged.id,
    title: merged.title,
    decisionId: 'd1',
    mandate: { strength: merged.strength, policyVersion: 'v1', basis: { via: 'listed' }, actor: { source: 'dsh', id: 'local' }, scope: '' },
    channels: [],
    ...(merged.ended ? { ended: merged.ended } : {}),
    ...(merged.attention ? { attention: merged.attention } : {}),
    assignments: [{ id: 'a1', state: stage.stage === 'ended' ? 'ended' : 'running', createdAt: merged.createdAt, startedAt: merged.createdAt }],
    inputs: [],
    undelivered: [],
    createdAt: merged.createdAt,
    updatedAt: merged.updatedAt,
    origin: { triggerId: 'e1', triggerIds: ['e1'] },
  }, stage)
  return {
    ...merged,
    ...stage,
    lane: fields.lane ?? derived.lane,
    displayStatus: fields.displayStatus ?? derived.displayStatus,
    activity: fields.activity ?? derived.activity,
  }
}

export const acceptDecision = (): NonNullable<TicketPageView['decision']> => ({
  id: 'd1', kind: 'accept', outcome: 'accept',
  reason: [{ code: 'explicitRouted' }], at: '2026-09-22T00:00:00Z', strength: 'explicit', ticketId: 't1',
  triggerIds: ['e1'], thread: 'dsh:router-1', rules: [], preview: '修一下登录页回归', ticketTitle: '修复回归',
})

export const ticketDetail = (overrides: Record<string, unknown> = {}): TicketPageView => {
  const base = ticketSummary()
  return {
    ...base,
    originPrompt: '修一下登录页回归',
    originActor: actor('dsh', 'local'),
    originAt: '2026-09-22T00:00:00Z',
    decision: acceptDecision(),
    threads: [{
      key: 'dsh:router-1', source: 'dsh', title: '修复登录页回归', stage: 'subscribed',
      latest: { actor: actor('dsh', 'local'), human: true, at: '2026-09-23T00:00:00Z', preview: '顺便改标题' },
      lastAt: '2026-09-23T00:00:00Z', createdAt: '2026-09-22T00:00:00Z', subscriptions: 1,
      tickets: [{ id: 't1', title: '修复回归', state: 'open' }], evaluating: undefined, pending: 0,
      pollError: undefined, url: undefined, facts: {},
    }],
    mandate: {
      strength: 'explicit', policyVersion: 'abcdef1234567890',
      basis: { via: 'addressed', sender: 'local', addressed: 'direct' },
      actor: actor('dsh', 'local'), scope: '修复登录页回归',
    },
    basis: { facts: [{ name: 'sender', value: 'local' }, { name: 'addressed', value: 'direct' }], legacy: false },
    environment: [{ key: 'DSH_SUPERAGENT_DIR', value: '/w/t1', description: { zh: '执行目录', en: 'Directory' }, owner: 'executor' }],
    workspace: {
      directory: '/w/t1',
      worktreeName: 'fix-regression-t1',
      git: {
        branch: 'fix-regression-t1',
        head: 'a1b2c3d',
        dirty: true,
        additions: 18,
        deletions: 4,
        changedFiles: [{ path: 'src/login.tsx', status: 'modified', additions: 18, deletions: 4 }],
        commits: [{ hash: 'a1b2c3d', subject: 'fix login redirect', at: '2026-09-22T00:02:00Z' }],
      },
    },
    backgroundTasks: {
      jobs: [{ id: 'job-1', label: 'npm test', status: 'running', running: true, leftToPerson: false }],
      subagents: [{ id: 'sub-1', status: 'running', running: true, model: 'deepseek-flash' }],
    },
    telemetry: {
      model: 'deepseek-account/deepseek-flash',
      turns: 2,
      steps: 5,
      toolCalls: 7,
      recentTools: [{ name: 'bash', preview: 'npm test' }],
      usage: { inputTokens: 1200, outputTokens: 340, cacheReadTokens: 800, reasoningTokens: 0, totalTokens: 2340 },
    },
    channels: [{ source: 'dsh', url: '', label: { zh: 'DSH 路由对话', en: 'DSH Router conversation' } }],
    assignments: [{
      id: 'a1', number: 1, durationMs: 42_000, state: 'running', createdAt: '2026-09-22T00:00:00Z', startedAt: '2026-09-22T00:01:00Z',
      report: { state: 'progress', summary: 'working', at: '2026-09-22T00:02:00Z' },
    }],
    inputs: [
      { id: 'i1', kind: 'trigger', triggerId: 'e2', at: '2026-09-22T00:03:00Z', delivered: false,
        trigger: { id: 'e2', actor: actor('dsh', 'local'), human: true, preview: '顺便改标题', thread: 'dsh:router-1' } },
      { id: 'i2', kind: 'policy-changed', at: '2026-09-22T00:04:00Z', delivered: true, from: 'aaaaaaaaaaaaaaaa', to: 'bbbbbbbbbbbbbbbb' },
    ],
    timeline: [
      { id: 'origin:e1', kind: 'origin', at: '2026-09-22T00:00:00Z', actor: actor('dsh', 'local'), text: '修一下登录页回归', thread: 'dsh:router-1' },
      { id: 'decision:d1', kind: 'decision', at: '2026-09-22T00:00:01Z', strength: 'explicit', scope: '修复登录页回归', rules: [] },
      { id: 'assignment:a1', kind: 'assignment', at: '2026-09-22T00:01:00Z', number: 1, state: 'running', durationMs: 42_000 },
    ],
    ...overrides,
  } as TicketPageView
}

export const problemOf = (code: SetupCode, values: Record<string, string> = {}) => new SetupError(code, values).problem

export interface PanelServer {
  tickets: { open: TicketRow[]; ended: TicketRow[] }
  ticketDetails: Record<string, TicketPageView>
  memories: {
    project: string | null
    workspaces: { workspaceId: string; path: string }[]
    entries: {
      scope: 'personal' | 'project'
      dimension: string
      condition: string
      value: string
      basis: string
      version: number
      effective: boolean
      sources: { session: string; message: string; day: string; optionRef: string }[]
    }[]
  }
  searchTickets?: TicketRow[]
  requests: { path: string; method: string; body?: unknown }[]
  /** Requests with undeclared query params or invalid body presence; asserted empty after each test. */
  misuse: string[]
  searching?: (query: string) => Promise<void>
  setup: { problem: SetupProblem | null }
  counts?: StateView['counts']
  health: Record<string, Health>
  /** When true, all API requests return an empty 404 to simulate the host plugin being stopped. */
  down: boolean
  /** Optional HTTP error override for `GET tickets` to test error/retry states. */
  failTickets?: { status: 400 | 404 | 409 | 500; error: string }
  /** Optional HTTP error override for `GET tickets/:id` by ticket id. */
  failDetail: Record<string, { status: 400 | 404 | 409 | 500; error: string; code?: string }>
  /** Count of responses not yet consumed by the client. */
  pending: number
  opened: string[]
}
export let server: PanelServer

const stateView = (): StateView => {
  const all = [...server.tickets.open, ...server.tickets.ended]
  const counts = server.counts ?? {
    todo: all.filter(i => i.lane === 'todo').length,
    inProgress: all.filter(i => i.lane === 'in_progress').length,
    inReview: all.filter(i => i.lane === 'in_review').length,
    blocked: all.filter(i => i.lane === 'blocked').length,
    done: all.filter(i => i.lane === 'done').length,
    activeAgents: server.setup.problem ? 0 : all.filter(i => i.activity.spinning).length,
    backgroundTasks: all.reduce((sum, i) => sum + i.background.runningJobs + i.background.runningSubagents, 0),
  }
  return {
    setup: server.setup,
    counts,
    health: server.health,
  }
}

function initial(): PanelServer {
  const ended = ticketSummary({
    id: 't0', number: 2, title: '旧工单', state: 'ended',
    ended: { at: '2026-09-21T00:00:00Z', by: 'human', reason: 'Human asked to stop', outcome: 'stopped' },
  }, { stage: 'ended' })
  return {
    health: {}, down: false, failDetail: {}, pending: 0, opened: [], requests: [], misuse: [],
    setup: { problem: null },
    tickets: { open: [ticketSummary()], ended: [ended] },
    ticketDetails: { t1: ticketDetail() },
    memories: { project: '/projects/demo', workspaces: [{ workspaceId: 'ws-1', path: '/projects/demo' }], entries: [] },
  }
}

/** A refusal response carrying the host's HTTP status code and JSON error body. */
class Refusal { constructor(readonly status: 400 | 404 | 409 | 500, readonly body: Record<string, unknown>) {} }
const refuse = (status: Refusal['status'], error: string, more: Record<string, unknown> = {}) => new Refusal(status, { error, ...more })
type Query<K extends keyof Api> = Api[K] extends { query?: infer Q } ? keyof NonNullable<Q> & string : never
interface Request<K extends keyof Api> { params: RouteParams<K>; query: Partial<Record<Query<K>, string>> }
type Answer<K extends keyof Api> = ApiResponse<K> | Refusal
type Route<K extends keyof Api> = { query?: readonly Query<K>[]; answer: (request: Request<K>) => Answer<K> | Promise<Answer<K>> }
const page = <T>(items: T[]) => ({ items, total: items.length, next_offset: null })

const ROUTES: { [K in keyof Api]: Route<K> } = {
  'GET state': { answer: stateView },
  'GET search': { query: ['q'], answer: async ({ query }) => {
    const q = (query.q ?? '').trim().toLowerCase()
    await server.searching?.(query.q ?? '')
    const pool = server.searchTickets ?? [...server.tickets.open, ...server.tickets.ended]
    const tickets = q ? pool.filter(item =>
      item.id.toLowerCase().includes(q)
      || `sa-${item.number}` === q
      || item.title.toLowerCase().includes(q)
      || item.summary.toLowerCase().includes(q)) : []
    return { tickets }
  } },
  'GET tickets': { query: ['state', 'offset', 'limit'], answer: ({ query }) => {
    if (server.failTickets) return refuse(server.failTickets.status, server.failTickets.error)
    const state = query.state ?? 'all'
    const all = [...server.tickets.open, ...server.tickets.ended]
    if (state === 'all') return page(all)
    if (state === 'ended' || state === 'done') return page(server.tickets.ended)
    if (state === 'open') return page(server.tickets.open)
    if (state === 'person' || state === 'working' || state === 'idle') return page(server.tickets.open.filter(item => item.stage === state))
    return page(all.filter(item => item.lane === state))
  } },
  'GET tickets/:id': { answer: ({ params }) => {
    const failed = server.failDetail[params.id]
    if (failed) return refuse(failed.status, failed.error, failed.code ? { code: failed.code } : {})
    if (server.ticketDetails[params.id]) return server.ticketDetails[params.id]!
    const summary = [...server.tickets.open, ...server.tickets.ended].find(item => item.id === params.id)
    return summary ? ticketDetail({
      id: summary.id, number: summary.number, title: summary.title, state: summary.state, stage: summary.stage,
      lane: summary.lane, displayStatus: summary.displayStatus, activity: summary.activity,
      ended: summary.ended, attention: summary.attention, sessionId: summary.sessionId,
      routerSessionId: summary.routerSessionId, directory: summary.directory, summary: summary.summary,
    }) : refuse(404, 'Ticket not found', { code: 'unknownTicket' })
  } },
}

function match(method: string, segments: string[]) {
  for (const key of Object.keys(ROUTES) as (keyof Api)[]) {
    const [verb, path] = key.split(' ') as [string, string]
    const pattern = path.split('/')
    if (verb !== method || pattern.length !== segments.length || !pattern.every((part, index) => part.startsWith(':')
      || part === segments[index])) continue
    return { key, params: Object.fromEntries(pattern.flatMap((part, index) => part.startsWith(':') ? [[part.slice(1),
      decodeURIComponent(segments[index]!)]] : [])) }
  }
  return undefined
}
async function run<K extends keyof Api>(key: K, params: Record<string, string>, query: URLSearchParams, body: unknown): Promise<Answer<K>> {
  const route: Route<K> = ROUTES[key]
  const read: readonly string[] = route.query ?? []
  for (const name of query.keys()) if (!read.includes(name)) server.misuse.push(`${key} with the query parameter ${name}`)
  if (body !== undefined) server.misuse.push(`${key} with a body`)
  const values: Partial<Record<Query<K>, string>> = {}
  for (const name of route.query ?? []) { const value = query.get(name); if (value !== null) values[name] = value }
  return route.answer({ params: params as RouteParams<K>, query: values })
}

/**
 * Response wrapper that increments `server.pending` when constructed and decrements it when `.text()` is consumed.
 */
class Reply extends Response {
  constructor(value: unknown, status: number) {
    super(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    server.pending++
  }
  override async text() { server.pending--; return super.text() }
  override async json() { server.pending--; return super.json() }
}

export function usePanelServer(cleanup: () => void) {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    server = initial()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
      if (server.down) return new Response(null, { status: 404 })
      const address = new URL(url, 'http://127.0.0.1:3082')
      const path = address.pathname.replace('/orchestrator/api/', '')
      const method = init?.method ?? 'GET'
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
      server.requests.push({ path: decodeURIComponent(`${path}${address.search}`), method, ...body === undefined ? {} : { body } })
      if (path === 'memory') {
        if (method === 'GET') {
          const session = address.searchParams.get('session')
          return new Reply(session ? { excerpt: '', options: '' } : server.memories, 200)
        }
        if (method === 'POST') return new Reply({ updated: true }, 200)
      }
      const route = match(method, path.split('/'))
      if (!route) return new Reply({ error: 'Unknown operation' }, 404)
      const answer = await run(route.key, route.params, address.searchParams, body)
      return answer instanceof Refusal ? new Reply(answer.body, answer.status) : new Reply(answer, 200)
    }))
  })
  afterEach(() => {
    try { expect(server.misuse).toEqual([]) }
    finally { cleanup(); vi.unstubAllGlobals() }
  })
}
