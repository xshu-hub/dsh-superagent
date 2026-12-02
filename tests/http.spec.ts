import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerHttp, type HttpHost } from '../src/app/http.ts'
import { Store } from '../src/app/store.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { dshKind, dshTrigger } from '../src/sources/dsh.ts'
import { SetupError } from '../src/setup.ts'
import { MemoryPanelStore } from '../src/app/memory-panel.ts'
import { ProfileMemory, memoryRequest } from '../src/app/profile-memory.ts'
import { memoryProject } from '../src/app/session-memory.ts'

type Handler = (req: unknown, res: unknown) => Promise<void>
type Headers = Record<string, string | undefined>

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-http-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function serve(overrides: Partial<HttpHost> = {}, host = '127.0.0.1') {
  let handler: Handler = async () => {}
  const ctx = { webServer: { host, port: 3082, register: (route: { handler: Handler }) => { handler = route.handler; return () => {} } },
    get: () => ({ browserPeer: { id: 'browser' }, admit: ({ headers }: { headers: Headers }) => headers.cookie
      ? { peer: { id: headers.cookie === 'local' ? 'browser' : 'api' } } : { rejection: 401 } }) }
  const sources = new SourceRegistry(() => store.settings())
  sources.register(dshKind)
  const runtime: HttpHost = {
    store,
    sources,
    executor: { activeCount: () => 1 },
    health: { runtime: { state: 'ready', detail: 'ok' } },
    ready: Promise.resolve(),
    configured: () => true,
    links: () => () => ({ url: '', label: { zh: 'DSH', en: 'DSH' } }),
    ticketEnvironment: () => [{ key: 'DSH_SUPERAGENT_DIR', value: '/w/t1', description: { zh: '目录', en: 'Dir' }, owner: 'executor' }],
    ...overrides,
  }
  registerHttp(ctx as never, runtime)
  return async (method: string, path: string, headers: Headers = {}, body?: string) => {
    let status = 0, text = ''
    const sent = Object.fromEntries(Object.entries({ host: '127.0.0.1:3082', 'x-orchestrator-request': '1', ...headers }).filter(([, value]) => value !== undefined))
    const req = { method, url: `/orchestrator/api/${path}`, headers: sent, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) } }
    await handler(req, { writeHead: (code: number) => { status = code }, end: (data = '') => { text = data } })
    return { status, body: text ? JSON.parse(text) as Record<string, unknown> : {} }
  }
}

it('authenticates memory access, resolves registered projects and protects concurrent single-entry edits', async () => {
  const ctx = { workspaceRegistry: { list: () => [{ id: 'here', path: directory }] } }
  const memory = new ProfileMemory(store.db, fn => store.atomic(fn))
  const owner = JSON.stringify(['local-web', 'test'])
  const origin = memory.record(owner, 'router-1', 'm1', 'ticket-1', '2026-12-02')
  store.triggers.save(dshTrigger({ sessionId: 'router-1', messageId: 'm1', text: '请记住这个约定', at: '2026-12-02T00:00:00.000Z' }))
  for (const scope of ['personal', 'project'] as const) memory.apply(origin, memoryProject(directory),
    memoryRequest.parse({ operation: 'save', origin: origin.seq, scope, dimension: 'report_style', value: scope }))
  const call = serve({ memoryPanel: new MemoryPanelStore(store, ctx as never, 'test') })
  const headers = { cookie: 'local', origin: 'http://127.0.0.1:3082', 'content-type': 'application/json' }
  expect((await call('GET', 'memory')).status).toBe(401)
  expect((await call('GET', 'memory', { cookie: 'other' })).status).toBe(403)
  expect((await call('GET', 'memory?workspaceId=unknown', headers)).status).toBe(404)
  expect((await call('GET', 'memory?session=other-user&message=m1', headers)).status).toBe(404)
  expect((await call('GET', 'memory?workspaceId=here&session=router-1&message=m1', headers)).body).toMatchObject({ excerpt: '请记住这个约定' })
  expect((await call('GET', 'memory', headers)).body.entries).toHaveLength(1)
  const list = async () => (await call('GET', 'memory?workspaceId=here', headers)).body.entries as ReturnType<MemoryPanelStore['list']>['entries']
  const initial = await list()
  expect(initial.map(e => e.scope)).toEqual(['personal', 'project'])
  expect(initial.map(e => e.effective)).toEqual([false, true])
  expect(initial[1]?.sources[0]).toMatchObject({ session: 'router-1', message: 'm1' })
  const change = { operation: 'correct', workspaceId: 'here', scope: 'project', dimension: 'report_style', condition: 'default', value: 'corrected', version: origin.seq }
  expect((await call('POST', 'memory', { cookie: 'local' }, JSON.stringify(change))).status).toBe(403)
  expect((await call('POST', 'memory', headers, JSON.stringify(change))).status).toBe(200)
  expect((await call('POST', 'memory', headers, JSON.stringify(change))).status).toBe(409)
  const corrected = (await list())[1]!
  expect(corrected.value).toBe('corrected')
  expect(corrected.sources[0]?.session).toMatch(/^memory-panel:/)
  expect((await call('POST', 'memory', headers, JSON.stringify({ ...change, operation: 'forget', version: corrected.version }))).status).toBe(200)
  expect((await list()).map(e => e.scope)).toEqual(['personal'])
  expect((await list())[0]?.effective).toBe(false)
  expect((await call('GET', 'memory', headers)).body.entries).toMatchObject([{ scope: 'personal', effective: true }])
})

it('creates rules without clobbering defaults, pauses and resumes learning, and filters worker directories from memory workspaces', async () => {
  const workerDir = join(directory, 'worker-t1')
  const projectDir = join(directory, 'app-repo')
  const at = '2026-12-02T00:00:00.000Z'
  store.tickets.save({
    id: 't1', title: 'work', decisionId: 'd1', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit', policyVersion: 'v1', basis: { via: 'listed' }, actor: { source: 'dsh', id: 'local' }, scope: '' },
    origin: { triggerId: 'tr1', triggerIds: ['tr1'] }, assignments: [], inputs: [],
    execution: { name: 'worker-t1', assignment: 'a1', directory: workerDir, target: { id: 'app', path: projectDir } },
  })
  const fs = await import('node:fs')
  fs.mkdirSync(workerDir, { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  const ctx = { workspaceRegistry: { list: () => [{ id: 'app', path: projectDir }, { id: 'wt', path: workerDir }] } }
  const call = serve({ memoryPanel: new MemoryPanelStore(store, ctx as never, 'test') })
  const headers = { cookie: 'local', origin: 'http://127.0.0.1:3082', 'content-type': 'application/json' }
  const initial = await call('GET', 'memory?workspaceId=app', headers)
  expect(initial.status).toBe(200)
  expect(initial.body.workspaces).toEqual([{ workspaceId: 'app', path: projectDir }])
  expect((await call('GET', 'memory?workspaceId=wt', headers)).status).toBe(404)

  // Quick-add two rules without condition: neither overwrites the other.
  expect((await call('POST', 'memory', headers, JSON.stringify({
    operation: 'create', workspaceId: 'app', scope: 'project', value: 'Run npm run check before shipping',
  }))).status).toBe(200)
  expect((await call('POST', 'memory', headers, JSON.stringify({
    operation: 'create', workspaceId: 'app', scope: 'project', value: 'Keep panel CSS one rule per line',
  }))).status).toBe(200)
  // Explicit duplicate condition returns 409 instead of silently overwriting.
  expect((await call('POST', 'memory', headers, JSON.stringify({
    operation: 'create', workspaceId: 'app', scope: 'project', dimension: 'report_style', condition: 'review', value: 'Brief',
  }))).status).toBe(200)
  expect((await call('POST', 'memory', headers, JSON.stringify({
    operation: 'create', workspaceId: 'app', scope: 'project', dimension: 'report_style', condition: 'review', value: 'Long',
  }))).status).toBe(409)
  const afterCreate = (await call('GET', 'memory?workspaceId=app', headers)).body.entries as ReturnType<MemoryPanelStore['list']>['entries']
  expect(afterCreate.filter(e => e.scope === 'project')).toHaveLength(3)

  // Pause & resume learned dimensions from the panel.
  expect((await call('POST', 'memory', headers, JSON.stringify({ operation: 'pause', workspaceId: 'app', scope: 'project' }))).status).toBe(200)
  const paused = (await call('GET', 'memory?workspaceId=app', headers)).body.entries as ReturnType<MemoryPanelStore['list']>['entries']
  expect(paused.filter(e => e.scope === 'project' && e.basis === 'paused')).toHaveLength(3)
  expect((await call('POST', 'memory', headers, JSON.stringify({ operation: 'resume', workspaceId: 'app', scope: 'project' }))).status).toBe(200)
  const resumed = (await call('GET', 'memory?workspaceId=app', headers)).body.entries as ReturnType<MemoryPanelStore['list']>['entries']
  expect(resumed.filter(e => e.scope === 'project' && e.basis === 'paused')).toHaveLength(0)
})

it('serves only the 4 read-only Kanban GET routes and rejects mutation verbs or removed settings/sources routes with 404', async () => {
  const setupProblem = new SetupError('gitTooOld').problem
  const call = serve({ setupProblem })
  expect(await call('GET', 'state')).toMatchObject({
    status: 200,
    body: {
      setup: { problem: { code: 'gitTooOld' } },
      counts: { todo: 0, inProgress: 0, inReview: 0, blocked: 0, done: 0, activeAgents: 0, backgroundTasks: 0 },
      health: { runtime: { state: 'ready', detail: 'ok' } },
    },
  })
  expect(await call('GET', 'search?q=missing')).toEqual({ status: 200, body: { tickets: [] } })
  expect(await call('GET', 'tickets?state=open&limit=5000&offset=bad')).toEqual({
    status: 200,
    body: { items: [], total: 0, next_offset: null },
  })
  expect(await call('GET', 'tickets/missing')).toEqual({ status: 404, body: { error: 'Ticket not found' } })
  expect(await call('GET', 'tickets/%E0%A4%A')).toEqual({ status: 400, body: { error: 'A path segment has a malformed escape' } })
  // Removed write and settings routes must not exist.
  for (const [verb, path] of [['GET', 'settings'], ['PUT', 'settings/executor'], ['POST', 'tickets/t1/stop'], ['POST', 'executor/pause'], ['GET', 'sources']] as const) {
    expect(await call(verb, path), `${verb} ${path}`).toEqual({ status: 404, body: { error: 'Route not found' } })
  }
})

it('returns full read-only Ticket detail with routerSessionId and ticket environment', async () => {
  const at = '2026-09-22T00:00:00.000Z'
  store.triggers.save({
    id: 'tr1', source: 'dsh', threads: [{ source: 'dsh', id: 'router-99' }],
    actor: { source: 'dsh', id: 'local' }, human: true, at, text: 'Fix login regression', meta: { sessionId: 'router-99' },
  })
  store.tickets.save({
    id: 't1', title: 'Fix login regression', decisionId: 'd1', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit', policyVersion: 'v1', basis: { via: 'listed', sender: 'local' }, actor: { source: 'dsh', id: 'local' }, scope: 'login' },
    origin: { triggerId: 'tr1', triggerIds: ['tr1'] },
    assignments: [{ id: 'a1', state: 'running', createdAt: at, startedAt: at }],
    inputs: [],
  })
  const call = serve()
  const detail = await call('GET', 'tickets/t1')
  expect(detail.status).toBe(200)
  expect(detail.body).toMatchObject({
    id: 't1',
    number: 1,
    lane: 'in_progress',
    displayStatus: 'working',
    title: 'Fix login regression',
    originPrompt: 'Fix login regression',
    routerSessionId: 'router-99',
    sessionId: 'worker-t1',
    environment: [{ key: 'DSH_SUPERAGENT_DIR', value: '/w/t1' }],
    workspace: { directory: '', worktreeName: '', git: null },
    backgroundTasks: { jobs: [], subagents: [] },
    telemetry: { turns: 0, steps: 0, toolCalls: 0 },
  })
})

it('answers only a same-origin request from the panel on the loopback address', async () => {
  const call = serve()
  const get = (headers: Headers) => call('GET', 'state', headers)
  for (const headers of [
    { 'x-orchestrator-request': undefined },
    { host: 'evil.example:3082' },
    { host: '127.0.0.1:9999' },
    { origin: 'http://evil.example' },
    { host: 'localhost:3082', origin: 'http://127.0.0.1:3082' },
  ]) {
    expect(await get(headers), JSON.stringify(headers)).toEqual({
      status: 403,
      body: { error: 'Same-origin panel request required' },
    })
  }
  expect(await get({ host: 'localhost:3082', origin: 'http://localhost:3082' })).toMatchObject({ status: 200 })
  expect(() => serve({}, '0.0.0.0')).toThrow('Orchestrator panel requires a loopback Web server')
})
