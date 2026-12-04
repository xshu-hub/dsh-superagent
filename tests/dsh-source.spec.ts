/** Built-in DSH Router Source tests: default policy seeding, synchronous decoration, inline pre-step candidate/follow-up injection, multi-session relays, and Format-v4 cold restore. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import type { SessionFormatEvent, SessionFormatHeader } from '@deepseek-ai/dsh-session-format'
import { SessionPersistenceNotFoundError, validateStoredEvents } from '@deepseek-ai/dsh-session-persistence'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { execFileSync, spawnSync } from 'node:child_process'
import type { CreatedWorktree } from '@deepseek-ai/dsh-experimental-worktree'
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { key } from '../src/core/index.ts'
import { messageId } from '../src/app/delivery.ts'
import { installWorkerSandbox } from '../src/app/worker-sandbox.ts'
import { deferred } from './fixtures/async.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { workerGitConfig } from '../src/infra/environment.ts'
import {
  ROUTER_PRESET, SOURCE, dshChannel, dshThreadKey, dshTriggerId, routerToolSession, verifyDshChannel,
} from '../src/sources/dsh.ts'
import { testMachine } from './fixtures/deployment.ts'

interface FakeTool {
  name: string
  execute: (args: unknown, execution: { signal: AbortSignal; concludeTurn?(): void }) => Promise<unknown>
}

interface FakeDshAgent {
  id: SessionId
  ctx: Context
  session: Session
  model: { current(): { provider: string; model: string } | undefined; select(value: { provider: string; model: string }): void }
  inbox: { nextTurn: UserMessage[]; nextStep: UserMessage[]; remove(id: string): boolean }
  status: 'idle' | 'running'
  followup(message: UserMessage): void
  steer(message: UserMessage): void
  inject(message: UserMessage): void
  cancel(): void
  whenIdle(): Promise<void>
  restrictions: unknown[]
  steered: UserMessage[]
  injected: UserMessage[]
}

interface Harness {
  ctx: Context
  runtime: Runtime
  stateDir: string
  workspaceDir: string
  archived: SessionId[]
  persisted: Map<string, SessionEvent[]>
  agents: Map<string, FakeDshAgent>
  tools: Map<string, Map<string, FakeTool>>
  sections: Map<string, () => string>
  createChatSession(id: string, options?: { preset?: string; cwd?: string; workspaceId?: string }): FakeDshAgent
  submitMessage(agent: FakeDshAgent, message: UserMessage, downstream?: PreStepDecision): Promise<PreStepDecision>
  runTool(sessionId: string, name: string, args: unknown): Promise<Record<string, unknown>>
  stop(): Promise<void>
}

async function createHarness(options: { stateDir?: string; persisted?: Map<string, SessionEvent[]>; beforeOpen?: (stateDir: string) => void } = {}): Promise<Harness> {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'dsh-source-'))
  const workspaceDir = mkdtempSync(join(tmpdir(), 'dsh-ws-'))
  const ctx = new Context()
  const archived: SessionId[] = []
  const persisted = new Map<string, SessionEvent[]>(options.persisted)
  const agents = new Map<string, FakeDshAgent>()
  const liveSessions = new Map<string, Session>()
  const tools = new Map<string, Map<string, FakeTool>>()
  const sections = new Map<string, () => string>()
  const workspaces: { id: WorkspaceId; path: string; title: string; createdAt: string; updatedAt: string; sessionIds: SessionId[] }[] = [
    { id: 'ws-user' as WorkspaceId, path: workspaceDir, title: 'user-ws', createdAt: '', updatedAt: '', sessionIds: [] },
  ]
  const turnNumbers = new Map<string, number>()

  let createdCounter = 0

  const makeAgent = (id: string, opts: { preset?: string; cwd?: string } = {}): FakeDshAgent => {
    const sid = SessionId(id)
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: Date.now(),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      isSeeded: false,
      ...(opts.preset ? { agentPreset: opts.preset } : {}),
    }
    const seed = persisted.get(id)
    const session = Session.create(sid, seed, header)
    liveSessions.set(id, session)
    persisted.set(id, [...session.snapshotEvents()])

    const agentCtx = new Context()
    const ownTools = new Map<string, FakeTool>()
    tools.set(id, ownTools)
    const restrictions: unknown[] = []
    agentCtx.reflect.provide('tools', {
      register: (tool: FakeTool) => { ownTools.set(tool.name, tool); return () => ownTools.delete(tool.name) },
      get: () => undefined,
      restrict: (rule: unknown) => { restrictions.push(rule); return () => {} },
      guard: () => () => {},
    })
    agentCtx.reflect.provide('skills', { register: () => () => {} })
    agentCtx.reflect.provide('systemPrompt', {
      section: (spec: { text: () => string }) => { sections.set(id, spec.text); return () => { sections.delete(id) } },
    })

    let selected: { provider: string; model: string } | undefined
    const steered: UserMessage[] = []
    const injected: UserMessage[] = []
    const inbox = {
      nextTurn: [] as UserMessage[],
      nextStep: [] as UserMessage[],
      remove: (messageId: string) => [inbox.nextTurn, inbox.nextStep].some(list => {
        const index = list.findIndex(item => item.id === messageId)
        if (index >= 0) list.splice(index, 1)
        return index >= 0
      }),
    }

    const agent: FakeDshAgent = {
      id: sid,
      ctx: agentCtx,
      session,
      restrictions,
      steered,
      injected,
      model: {
        current: () => selected,
        select: value => { selected = value },
      },
      inbox,
      status: 'idle',
      followup: message => { inbox.nextTurn.push(message); agent.status = 'running' },
      steer: message => { inbox.nextStep.push(message); steered.push(message); agent.status = 'running' },
      inject: message => { injected.push(message) },
      cancel: () => {},
      whenIdle: async () => {},
    }
    agents.set(id, agent)
    return agent
  }

  const preStepListeners: ((packet: {
    agent: Agent; messages: UserMessage[]; turn: number; step: number; signal: AbortSignal
    modelSelection: { provider: string; model: string }
  }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>)[] = []

  const origOn = ctx.on.bind(ctx)
  ctx.on = ((name: string, listener: unknown, options?: { prepend?: boolean }) => {
    if (name === 'agent/pre-step') {
      const fn = listener as typeof preStepListeners[number]
      if (options?.prepend) preStepListeners.unshift(fn)
      else preStepListeners.push(fn)
      return () => {
        const idx = preStepListeners.indexOf(fn)
        if (idx >= 0) preStepListeners.splice(idx, 1)
      }
    }
    return origOn(name as never, listener as never, options as never)
  }) as typeof ctx.on

  const runPreStep = async (agent: FakeDshAgent, message: UserMessage, downstream: PreStepDecision = { kind: 'enter', messages: [message] }): Promise<PreStepDecision> => {
    const turn = (turnNumbers.get(agent.id) ?? 0) + 1
    turnNumbers.set(agent.id, turn)
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    agent.session.append('turn/start', { turn })
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    const packet = {
      agent: agent as unknown as Agent,
      messages: [message],
      turn,
      step: 1,
      signal: new AbortController().signal,
      modelSelection: agent.model.current() ?? { provider: 'deepseek', model: 'deepseek-chat' },
    }
    let index = 0
    const next = async (): Promise<PreStepDecision> => {
      const listener = preStepListeners[index++]
      if (!listener) return downstream
      return listener(packet, next)
    }
    const decision = await next()
    if (decision.kind === 'enter') {
      for (const item of decision.messages) agent.session.append('user/message', item, { surfaceOp: 'append' })
    }
    agent.session.append('turn/end', { turn, reason: { kind: decision.kind === 'enter' ? 'completed' : 'blocked' } })
    persisted.set(agent.id, [...agent.session.snapshotEvents()])
    return decision
  }

  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  const answers: Record<string, string> = {
    'git config -z --show-origin --get user.useConfigOnly': `file:${workerGitConfig(stateDir)}\0true\0`,
    'git config -z --show-scope --get-regexp ^(credential\\..*|http\\..*extraheader)$': 'global\0credential.helper\n\0',
  }
  const subprocess = {
    spawn: (spec: { argv: readonly string[]; cwd: string }) => {
      const argv = [...spec.argv]
      if (argv[0] === 'cmd.exe' && argv[1] === '/d' && argv[2] === '/c') argv.splice(0, 3)
      while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
      if (argv[0] === 'git' && ['rev-parse', 'symbolic-ref', 'show-ref'].includes(argv[1]!)) {
        const result = spawnSync('git', argv.slice(1), { cwd: spec.cwd, encoding: 'utf8' })
        return { done: Promise.resolve({ exitCode: result.status, signal: result.signal }),
          collected: { stdout: reader(result.stdout ?? ''), stderr: reader(result.stderr ?? '') } }
      }
      return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: reader(answers[argv.join(' ')] ?? ''), stderr: reader('') } }
    },
  }

  const agentsService = { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
  const sessionsService = {
    get: (id: string) => liveSessions.get(id),
    flush: async (session: Session) => {
      persisted.set(session.id, [...session.snapshotEvents()])
      return true
    },
  }
  const workspaceRegistry = {
    list: () => workspaces,
    get: (id: WorkspaceId) => workspaces.find(item => item.id === id),
    create: async (cwd: string) => {
      const existing = workspaces.find(item => item.path === cwd)
      if (existing) return existing
      const created = { id: `ws-${workspaces.length}` as WorkspaceId, path: cwd, title: cwd, createdAt: '', updatedAt: '', sessionIds: [] as SessionId[] }
      workspaces.push(created)
      return created
    },
    get archivedSessionIds() { return archived },
  }
  const sessionController = {
    create: async (request: { sessionId?: string; workspaceId?: WorkspaceId; cwd?: string; agentPreset?: string }) => {
      const sid = request.sessionId ?? `session-${++createdCounter}`
      const ws = request.workspaceId ? workspaces.find(item => item.id === request.workspaceId) : undefined
      const cwd = request.cwd ?? ws?.path ?? stateDir
      if (!agents.has(sid)) {
        const created = makeAgent(sid, { ...(request.agentPreset ? { preset: request.agentPreset } : {}), cwd })
        if (ws && !ws.sessionIds.includes(created.id)) ws.sessionIds.push(created.id)
        ctx.emit('agent/created', { agent: created as unknown as Agent, source: 'startup' })
      }
      return { sessionId: SessionId(sid), ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}) }
    },
    resolveAgent: async (id: SessionId) => {
      const live = agents.get(id)
      if (live) return { agent: live }
      if (persisted.has(id)) {
        const resumed = makeAgent(id, { preset: ROUTER_PRESET, cwd: workspaceDir })
        ctx.emit('agent/created', { agent: resumed as unknown as Agent, source: 'resume' })
        return { agent: resumed }
      }
      return { error: { code: 'session/not-found' } }
    },
    selectModel: async () => {},
    rename: async () => {},
    modelCatalog: async () => ({ default: null, groups: [], routableProviders: [], failures: [] }),
  }
  const sessionPersistence = {
    flush: async () => {},
    open: async (id: SessionId) => {
      const events = persisted.get(id)
      if (!events) throw new SessionPersistenceNotFoundError(id)
      return {
        read: async (offset = 0, length = 500) => ({ eventState: 'detached' as const, events: events.slice(offset, offset + length) }),
        close: async () => {},
        [Symbol.asyncDispose]: async () => {},
      }
    },
  }

  for (const [name, service] of Object.entries({
    agents: agentsService,
    agentPresets: {},
    sessions: sessionsService,
    llm: { resolveCallConfig: async (value: unknown) => value },
    workspaceRegistry,
    sessionController,
    sessionPersistence,
    permissionPresets: { set: () => {} },
    subprocess,
    webServer: { host: '127.0.0.1', port: 3082, register: () => () => {} },
  })) ctx.reflect.provide(name, service)

  options.beforeOpen?.(stateDir)
  const runtime = new Runtime(ctx, testMachine({ stateDir }), () => {})
  await runtime.ready

  const createChatSession = (id: string, opts: { preset?: string; cwd?: string; workspaceId?: string } = {}) => {
    const preset = opts.preset ?? ROUTER_PRESET
    const cwd = opts.cwd ?? workspaceDir
    const agent = makeAgent(id, { preset, cwd })
    const ws = workspaces.find(item => item.id === (opts.workspaceId ?? 'ws-user'))
    if (ws && !ws.sessionIds.includes(agent.id)) ws.sessionIds.push(agent.id)
    ctx.emit('agent/created', { agent: agent as unknown as Agent, source: 'startup' })
    return agent
  }

  const runTool = async (sessionId: string, name: string, args: unknown) =>
    await tools.get(sessionId)!.get(name)!.execute(args, { signal: new AbortController().signal }) as Record<string, unknown>

  return {
    ctx,
    runtime,
    stateDir,
    workspaceDir,
    archived,
    persisted,
    agents,
    tools,
    sections,
    createChatSession,
    submitMessage: runPreStep,
    runTool,
    stop: async () => {
      await runtime.stop()
      rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      if (!options.stateDir) rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}

describe('DSH Superagent Router Source', () => {
  let harness: Harness | undefined
  afterEach(async () => {
    await harness?.stop()
    harness = undefined
    vi.restoreAllMocks()
  })

  it('keeps permission selection independent of Router creation, switching, resume and release', async () => {
    harness = await createHarness()
    const { ctx, runtime, tools } = harness
    const set = vi.spyOn(ctx.permissionPresets, 'set')
    const user = harness.createChatSession('switch-router', { preset: 'standard' })
    const select = (preset: string) => {
      ctx.emit('agent-preset/selected', user.id, preset)
    }
    select(ROUTER_PRESET)
    expect(tools.get(user.id)?.has('orchestrator_route')).toBe(true)
    select('standard')
    expect(tools.get(user.id)?.has('orchestrator_route')).toBe(false)
    select(ROUTER_PRESET)
    const fresh = harness.createChatSession('fresh-router')
    await runtime.sessions.ensure(fresh.id, harness.workspaceDir, 'Router', 'orchestrator')
    expect(set).not.toHaveBeenCalled()
    await runtime.sessions.ensure(workerSessionId('perm'), harness.workspaceDir, 'Worker', 'worker')
    expect(set).toHaveBeenCalledTimes(1)
    expect(set.mock.calls[0]?.[1]).toBe('danger-full-access')
  })

  it.each(['relay', 'notice'] as const)('keeps %s ordered per session across a stalled delivery, backoff and retry', async kind => {
    harness = await createHarness()
    const { runtime, ctx } = harness
    const a = harness.createChatSession('busy-router'), b = harness.createChatSession('free-router')
    const hold = deferred<void>()
    const original = ctx.sessionController.resolveAgent.bind(ctx.sessionController)
    let stall = true
    vi.spyOn(ctx.sessionController, 'resolveAgent').mockImplementation(async id => {
      if (stall && id === a.id) {
        await hold.promise
        return { error: { code: 'session/agent-busy' } } as Awaited<ReturnType<typeof original>>
      }
      return original(id)
    })
    const enqueue = (id: string, text: string) => kind === 'relay'
      ? runtime.sessions.relay(id, text, text)
      : runtime.sessions.notify(id, text, { text }, text)
    const messages = (agent: FakeDshAgent) => (kind === 'relay' ? agent.steered : agent.injected)
      .map(m => m.content[0]?.type === 'text' ? m.content[0].text : '')
    const wanted = (text: string) => kind === 'relay' ? text : JSON.stringify({ text })
    try {
      enqueue(a.id, 'first'); enqueue(a.id, 'second'); enqueue(b.id, 'other')
      await vi.waitFor(() => expect(messages(b)).toEqual([wanted('other')]))
      expect(messages(a)).toEqual([])
    } finally { hold.resolve() }
    await runtime.effects.idle(kind)
    expect(runtime.effects.pending(kind, a.id + ':first')).toBe(true)
    enqueue(b.id, 'during-backoff')
    await runtime.effects.idle(kind)
    expect(messages(b)).toEqual([wanted('other'), wanted('during-backoff')])
    expect(messages(a)).toEqual([])
    stall = false
    runtime.store.db.prepare('UPDATE effect SET due=0 WHERE kind=?').run(kind)
    await runtime.effects.idle(kind)
    expect(messages(a)).toEqual([wanted('first'), wanted('second')])
  })

  it.each(['available', 'archived', 'missing', 'unknown'] as const)('recovers the old SQLite queue when its previous Router is %s', async target => {
    const hasMaster = target !== 'unknown'
    harness = await createHarness({ beforeOpen: stateDir => {
      const old = new Store(join(stateDir, 'orchestrator.sqlite'))
      try {
        if (hasMaster) old.set('master-id', 'previous-router')
        const insert = old.db.prepare('INSERT INTO effect(kind,key,value,seq,due,since,attempts,generation) VALUES(?,?,?,?,?,?,2,3)')
        const later = Number.MAX_SAFE_INTEGER, since = new Date().toISOString()
        insert.run('relay', 'old-report', JSON.stringify({ text: 'report' }), 1, later, since)
        insert.run('notice', 'old-notice', JSON.stringify({ value: { n: 1 }, summary: 'status' }), 2, later, since)
        insert.run('relay', 'old-duplicate', JSON.stringify({ text: 'already delivered' }), 3, later, since)
        insert.run('relay', 'new:report', JSON.stringify({ sessionId: 'new', text: 'new report' }), 4, later, since)
      } finally { old.close() }
    } })
    const { runtime } = harness
    let previous = harness.createChatSession('previous-router')
    const current = harness.createChatSession('new')
    if (target === 'archived') harness.archived.push(previous.id)
    if (target === 'missing') {
      harness.agents.delete(previous.id)
      harness.persisted.delete(previous.id)
    }
    const duplicateId = runtime.sessions.promptedId('old-duplicate')
    const alreadyDelivered: UserMessage = { id: duplicateId, role: 'user', content: [{ type: 'text', text: 'already delivered' }],
      source: { kind: 'dsh-superagent', form: 'relay' } }
    previous.inbox.nextStep.push(alreadyDelivered)
    const rows = runtime.store.db.prepare('SELECT key, value, attempts, generation, due FROM effect ORDER BY seq').all()
    expect(rows[0]).toMatchObject({ key: 'old-report', attempts: 2, generation: 3, due: Number.MAX_SAFE_INTEGER })
    expect(JSON.parse(String(rows[0]!.value)).sessionId).toBe(hasMaster ? previous.id : undefined)
    runtime.store.db.exec('UPDATE effect SET due=0')
    await runtime.effects.idle()
    expect(current.steered.map(m => m.id)).toEqual([runtime.sessions.promptedId('new:report')])
    if (target === 'archived' || target === 'missing') {
      const pending = runtime.store.db.prepare("SELECT error FROM effect WHERE key IN ('old-report','old-notice')").all()
      expect(pending.map(row => row.error)).toEqual([expect.stringContaining(target), expect.stringContaining(target)])
      if (target === 'archived') harness.archived.length = 0
      else {
        previous = harness.createChatSession('previous-router')
        previous.inbox.nextStep.push(alreadyDelivered)
      }
      runtime.store.db.exec('UPDATE effect SET due=0')
      await runtime.effects.idle()
    }
    if (hasMaster) {
      expect(previous.steered.map(m => m.id)).toEqual([runtime.sessions.promptedId('old-report')])
      expect(previous.injected.map(m => m.id)).toEqual([messageId('notice:old-notice:' + key('{"n":1}'))])
      expect(runtime.effects.pending('relay')).toBe(false)
      expect(runtime.effects.pending('notice')).toBe(false)
    } else {
      expect(previous.steered).toEqual([])
      expect(previous.injected).toEqual([])
      expect(runtime.store.db.prepare('SELECT error FROM effect WHERE key=?').get('old-report')?.error).toContain('no destination')
      expect(runtime.effects.pending('notice', 'old-notice')).toBe(true)
    }
  })

  it('decorates Superagent Router sessions synchronously on creation, injects candidate cards inline in pre-step, and ignores standard sessions', async () => {
    harness = await createHarness()
    const { runtime, workspaceDir } = harness
    expect(runtime.store.settings().policy.sources.dsh?.allowed).toEqual(expect.arrayContaining([{ id: 'local', name: 'Local' }]))

    const router = harness.createChatSession('router-1', { cwd: workspaceDir })
    // Synchronously decorated before any pre-step runs!
    expect(harness.tools.get('router-1')?.has('orchestrator_route')).toBe(true)
    expect(harness.sections.get('router-1')?.()).toContain('Superagent Router')

    const userMsg: UserMessage = {
      id: 'u-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Create hello.txt in this workspace' }],
      source: { kind: 'user' },
    }
    const decision = await harness.submitMessage(router, userMsg)
    expect(decision.kind).toBe('enter')
    const entered = decision.kind === 'enter' ? decision.messages : []
    expect(entered).toHaveLength(2)
    expect(entered[0]).toBe(userMsg)
    const candidatePayload = JSON.parse(entered[1]!.content[0]!.type === 'text' ? entered[1]!.content[0]!.text : '{}') as Record<string, unknown>
    expect(candidatePayload).toMatchObject({
      kind: 'candidate',
      trigger_id: dshTriggerId('u-1'),
      strength: 'explicit',
    })

    // Background assessment effect was cancelled because candidate was delivered inline.
    expect(runtime.effects.pending('assessment')).toBe(false)
    await runtime.pump()
    await runtime.idle()
    expect(router.steered).toEqual([])

    const triggerId = dshTriggerId('u-1')
    const routed = await harness.runTool('router-1', 'orchestrator_route', {
      decisions: [{ kind: 'accept', trigger_id: triggerId, title: 'Create hello.txt', worktree_name: 'create-hello', acknowledgement: '收到，开始创建 hello.txt。' }],
    }) as { results: { ticket?: { ticket_id: string } }[] }
    const ticketId = routed.results[0]!.ticket!.ticket_id
    const ticket = runtime.store.tickets.get(ticketId)!
    expect(runtime.ticketEnvironment(ticket).find(item => item.key === 'DSH_SUPERAGENT_DSH_WORKSPACE')?.value).toBe(workspaceDir)

    // Upstream rejection short-circuits without creating a Trigger.
    const rejected = await harness.submitMessage(router, {
      id: 'u-rejected' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Should be rejected' }],
      source: { kind: 'user' },
    }, { kind: 'reject' })
    expect(rejected).toEqual({ kind: 'reject' })
    expect(runtime.store.triggers.get(dshTriggerId('u-rejected'))).toBeUndefined()

    // Non-ROUTER_PRESET sessions pass through untouched and undecorated.
    const standard = harness.createChatSession('std-1', { preset: 'standard', cwd: workspaceDir })
    expect(harness.tools.get('std-1')?.size ?? 0).toBe(0)
    const stdMsg: UserMessage = { id: 'u-std' as MessageId, role: 'user', content: [{ type: 'text', text: 'Normal chat' }], source: { kind: 'user' } }
    const passed = await harness.submitMessage(standard, stdMsg)
    expect(passed).toEqual({ kind: 'enter', messages: [stdMsg] })
    expect(runtime.store.triggers.get(dshTriggerId('u-std'))).toBeUndefined()
  })

  it('routes follow-ups to the selected Ticket and routes worker relays strictly back to each Ticket\'s own Router Session', async () => {
    harness = await createHarness()
    const { runtime } = harness
    const routerA = harness.createChatSession('router-a')
    const routerB = harness.createChatSession('router-b')

    await harness.submitMessage(routerA, { id: 'a-1' as MessageId, role: 'user', content: [{ type: 'text', text: 'Fix header' }], source: { kind: 'user' } })
    await harness.submitMessage(routerB, { id: 'b-1' as MessageId, role: 'user', content: [{ type: 'text', text: 'Fix footer' }], source: { kind: 'user' } })

    const resA = await harness.runTool('router-a', 'orchestrator_route', {
      decisions: [{ kind: 'accept', trigger_id: dshTriggerId('a-1'), title: 'Fix header', worktree_name: 'fix-header', acknowledgement: '收到，修复页眉。' }],
    }) as { results: { ticket?: { ticket_id: string } }[] }
    const resB = await harness.runTool('router-b', 'orchestrator_route', {
      decisions: [{ kind: 'accept', trigger_id: dshTriggerId('b-1'), title: 'Fix footer', worktree_name: 'fix-footer', acknowledgement: '收到，修复页脚。' }],
    }) as { results: { ticket?: { ticket_id: string } }[] }
    const ticketA = resA.results[0]!.ticket!.ticket_id
    const ticketB = resB.results[0]!.ticket!.ticket_id
    await runtime.pump()
    await runtime.idle()

    // Shared Router input reaches a Worker only after selecting a ticket.
    const followDecision = await harness.submitMessage(routerA, {
      id: 'a-2' as MessageId, role: 'user', content: [{ type: 'text', text: 'Also align the icon' }], source: { kind: 'user' },
    })
    const followMessages = followDecision.kind === 'enter' ? followDecision.messages : []
    expect(followMessages).toHaveLength(2)
    expect(JSON.parse(followMessages[1]!.content[0]!.type === 'text' ? followMessages[1]!.content[0]!.text : '{}')).toMatchObject({
      kind: 'candidate',
      trigger_id: dshTriggerId('a-2'),
    })
    expect(runtime.store.triggers.disposition(dshTriggerId('a-2'))?.fanout).toEqual([])
    await harness.runTool('router-a', 'orchestrator_route', { decisions: [{ kind: 'attach', ticket_id: ticketA, trigger_id: dshTriggerId('a-2') }] })
    const threadA = runtime.store.threads.get(dshThreadKey('router-a'))!
    expect(threadA.evaluating).toBeUndefined()
    expect(runtime.store.tickets.get(ticketA)!.inputs.some(input => input.kind === 'trigger' && input.triggerId === dshTriggerId('a-2'))).toBe(true)

    // Worker A reports ready -> relayed ONLY to routerA, never routerB!
    await harness.runTool(workerSessionId(ticketA), 'orchestrator_report', { state: 'ready', summary: 'Header fixed.' })
    await runtime.idle()
    expect(routerA.steered.map(m => JSON.parse(m.content[0]!.type === 'text' ? m.content[0]!.text : '{}'))).toEqual([
      expect.objectContaining({ kind: 'worker_report', state: 'ready', ticket: expect.objectContaining({ ticket_id: ticketA }) }),
    ])
    expect(routerB.steered).toEqual([])

    // Human follow-up after completion resumes ticketA.
    await harness.submitMessage(routerA, {
      id: 'a-3' as MessageId, role: 'user', content: [{ type: 'text', text: 'One more tweak please' }], source: { kind: 'user' },
    })
    await runtime.pump()
    await runtime.idle()
    await harness.runTool('router-a', 'orchestrator_route', { decisions: [{ kind: 'attach', ticket_id: ticketA, trigger_id: dshTriggerId('a-3') }] })
    const resumed = runtime.store.tickets.get(ticketA)!
    expect(resumed.ended).toBeUndefined()
    expect(resumed.inputs.some(input => input.kind === 'resumed')).toBe(true)
    void ticketB
  })

  const human = (id: string, text: string): UserMessage => ({
    id: id as MessageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
  })
  async function acceptIn(h: Harness, label: string) {
    const cwd = mkdtempSync(join(h.workspaceDir, label))
    const workspace = await h.ctx.workspaceRegistry.create(cwd)
    const router = h.createChatSession('router-' + label, { cwd, workspaceId: workspace.id })
    await h.submitMessage(router, human(label, 'Work on ' + label))
    const reply = await h.runTool(router.id, 'orchestrator_route', { decisions: [{
      kind: 'accept', trigger_id: dshTriggerId(label), title: label, worktree_name: 'work', acknowledgement: 'Working on it.',
    }] })
    const id = (reply.results as { ticket: { ticket_id: string } }[])[0]!.ticket.ticket_id
    await h.runtime.idle()
    return { router, worker: h.agents.get(workerSessionId(id))!, id, cwd }
  }
  // Use real repositories and branch registration. Only the Forge Session service is controlled so tests
  // can stop between Git creation, Session recording and publication of the ticket's execution directory.
  function gitWorkspace(h: Harness, name: string) {
    const path = realpathSync.native(mkdtempSync(join(h.workspaceDir, name)))
    const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q')
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-q', '--allow-empty', '-m', 'base')
    return path
  }
  function installForge(h: Harness, checkpoint: (record: CreatedWorktree, save: () => void) => Promise<void>) {
    const cwd = new Map<string, string>(), records = new Map<string, CreatedWorktree>()
    h.ctx.reflect.provide('workingDirectory', {
      ensure: async (agent: Agent) => cwd.get(agent.id) ?? agent.session.header.cwd,
      get: (session: Session) => cwd.get(session.id) ?? session.header.cwd,
      set: async (agent: Agent, path: string) => { cwd.set(agent.id, path); return path },
    })
    h.ctx.reflect.provide('sessionProjections', { snapshot: (session: Session) => {
      const record = records.get(session.id)
      return { values: { worktree: record ? [{ owned: true, worktree: record }] : [] } }
    } })
    const create = vi.fn(async (agent: Agent, request: { name: string; from: string }) => {
      const root = realpathSync.native(agent.session.header.cwd!)
      const path = join(root, request.name)
      execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', request.name, path, request.from], { stdio: 'pipe' })
      const record = { repositoryRoot: root, path, branch: request.name, baseCommit: request.from }
      await checkpoint(record, () => { cwd.set(agent.id, path); records.set(agent.id, record) })
      return record
    })
    h.ctx.reflect.provide('worktrees', { create })
    return create
  }
  async function newTicket(h: Harness, router: FakeDshAgent, label: string, workspaceId: string) {
    await h.submitMessage(router, human(label, 'Start ' + label))
    const result = await h.runTool(router.id, 'orchestrator_route', { decisions: [{
      kind: 'accept', trigger_id: dshTriggerId(label), title: label, worktree_name: 'work', workspace_id: workspaceId,
      acknowledgement: 'Accepted ' + label,
    }] })
    return (result.results as { ticket: { ticket_id: string } }[])[0]!.ticket.ticket_id
  }

  it('routes one message to separate projects and gives each Worker only its own request', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('split-router', { cwd: h.workspaceDir, workspaceId: 'ws-user' })
    const guide = await h.ctx.workspaceRegistry.create(mkdtempSync(join(h.workspaceDir, 'guide-')))
    const cli = await h.ctx.workspaceRegistry.create(gitWorkspace(h, 'cli-'))
    installForge(h, async (_record, save) => { save() })
    const entries = [
      { title: 'Guide', worktree_name: 'guide', workspace_id: guide.id, excerpt: 'Update the guide at ' + guide.path },
      { title: 'CLI', worktree_name: 'batch', workspace_id: cli.id, excerpt: 'Add batch conversion at ' + cli.path },
      { title: 'Checklist', worktree_name: 'checklist', excerpt: 'Create a trial checklist here.' },
    ]
    const shared = 'Keep the examples suitable for beginners.'
    const triggerId = dshTriggerId('trial')
    await h.submitMessage(router, human('trial', [...entries.map(entry => entry.excerpt), shared].join('\n')))
    const args = { trigger_id: triggerId, items: entries, shared_context: shared, acknowledgement: 'I will prepare the guide, CLI and checklist.' }
    const split = (items = entries) => h.runTool(router.id, 'orchestrator_split', { ...args, items })
    await expect(split([entries[0]!, { ...entries[0]!, title: 'Duplicate' }])).rejects.toThrow('distinct, exact quotation')
    expect(h.runtime.store.tickets.list()).toHaveLength(0)
    const first = await split()
    expect(first.tickets).toHaveLength(3)
    expect(await split()).toMatchObject({ tickets: first.tickets, reused: true })
    await h.runtime.idle()
    const tickets = h.runtime.store.tickets.list()
    expect(tickets).toHaveLength(3)
    expect(h.runtime.store.replyStatus(key('ack', triggerId))).toBeDefined()
    for (const [index, entry] of entries.entries()) {
      const ticket = tickets.find(item => item.title === entry.title)!
      const source = h.runtime.store.triggers.get(ticket.origin.triggerId)
      expect(source).toMatchObject({ text: entry.excerpt + '\n\n' + shared, parentTriggerId: triggerId })
      expect(h.runtime.store.replyStatus(key('ack', ticket.origin.triggerId))).toBeUndefined()
      expect(ticket.execution?.target?.id).toBe(entry.workspace_id ?? 'ws-user')
      const messages = h.agents.get(workerSessionId(ticket.id))?.inbox.nextTurn.flatMap(message =>
        message.content.flatMap(block => block.type === 'text' ? [block.text.replaceAll('\\\\', '\\')] : []))
      const assignment = h.agents.get(workerSessionId(ticket.id))?.inbox.nextTurn[0]?.content[0]
      expect(assignment?.type === 'text' && JSON.parse(assignment.text)).toMatchObject({
        execution_directory: ticket.execution?.directory,
        target_project_directory: ticket.execution?.target?.path,
        git_worktree: entry.title === 'CLI',
      })
      for (const [other, sibling] of entries.entries()) {
        expect(messages?.some(message => message.includes(sibling.excerpt.replaceAll('\\\\', '\\'))), messages?.join('\n')).toBe(other === index)
      }
    }
    expect(tickets.find(ticket => ticket.title === 'CLI')?.execution?.worktree?.path).toBeTruthy()
    expect(tickets.find(ticket => ticket.title === 'Guide')?.execution?.worktree).toBeUndefined()
  })

  it('binds the native Worker policy to the actual Git checkout throughout a tool call', async () => {
    const h = harness = await createHarness()
    const source = gitWorkspace(h, 'repo-')
    const workspace = await h.ctx.workspaceRegistry.create(source)
    const router = h.createChatSession('isolation-router', { cwd: source, workspaceId: workspace.id })
    installForge(h, async (_record, save) => { save() })
    const id = await newTicket(h, router, 'isolation', workspace.id)
    await h.runtime.idle()
    const worker = h.agents.get(workerSessionId(id))!
    const ticket = h.runtime.store.tickets.get(id)!
    const checkout = ticket.execution?.worktree?.path
    expect(checkout).toBeTruthy()

    const ctx = new Context()
    const base = { mode: 'danger-full-access', workspaceRoot: source, additionalWritableRoots: [source] }
    const policy = { resolve: (_request: { session: Session }) => base }
    ctx.reflect.provide('sandboxPolicy', policy)
    ctx.reflect.provide('sandbox', {})
    ctx.reflect.provide('fs', { sandboxMode: 'workspace-write' })
    const dispose = installWorkerSandbox(ctx, () => ticket)
    const request = { session: worker.session }
    const execute = (args: object) => ctx.waterfall('tools/execute', {
      name: 'write', agent: worker as unknown as Agent, arguments: args,
    } as never, async () => {
      await Promise.resolve()
      expect(policy.resolve(request)).toMatchObject({ mode: 'workspace-write', workspaceRoot: checkout, additionalWritableRoots: [] })
      expect(policy.resolve({ session: router.session })).toBe(base)
      return { content: [] }
    })
    try {
      expect(policy.resolve(request)).toBe(base)
      expect(await execute({})).toEqual({ content: [] })
      expect(await execute({ sandbox_permissions: 'require_escalated' })).toMatchObject({ isError: true })
      expect(policy.resolve(request)).toBe(base)
    } finally { dispose() }
  })

  it('accepts an explicit project path from another workspace and reuses it on later tickets', async () => {
    const h = harness = await createHarness(), router = h.createChatSession('sample')
    const path = mkdtempSync(join(h.workspaceDir, 'project with spaces '))
    for (const label of ['first', 'second']) {
      await h.submitMessage(router, human(label, '了解一下 ' + path + ' 这个项目'))
      const accept = () => h.runTool(router.id, 'orchestrator_route', { decisions: [{
        kind: 'accept', trigger_id: dshTriggerId(label), workspace_path: path,
        title: label, acknowledgement: 'Inspecting the project.', worktree_name: 'inspect',
      }] })
      const result = await accept()
      const registered = h.ctx.workspaceRegistry.list().filter(ws => ws.path === path)
      expect(registered).toHaveLength(1)
      const target = { id: registered[0]!.id, path }
      expect(result.results).toMatchObject([{ decision: 'accept', ticket: { target_workspace: target } }])
      const ticket = h.runtime.store.tickets.list().find(t => t.title === label)!
      expect(ticket.execution?.target).toEqual(target)
      expect((await accept()).results).toMatchObject([{ ticket: { ticket_id: ticket.id } }])
    }
    expect(h.runtime.store.tickets.list()).toHaveLength(2)
  })

  it.each(['path is not a directory', 'workspace registration failed'])('refuses the ticket on %s without using the source workspace', async reason => {
    const h = harness = await createHarness(), router = h.createChatSession('sample')
    const path = join(h.workspaceDir, 'unavailable')
    await h.submitMessage(router, human('bad-target', '了解一下 ' + path + ' 这个项目'))
    vi.spyOn(h.ctx.workspaceRegistry, 'create').mockRejectedValueOnce(new Error(reason))
    const result = await h.runTool(router.id, 'orchestrator_route', { decisions: [{
      kind: 'accept', trigger_id: dshTriggerId('bad-target'), workspace_path: path, workspace_id: 'ws-user',
      title: 'Inspect project', acknowledgement: 'Inspecting.', worktree_name: 'inspect',
    }] })
    expect(result.results).toMatchObject([{ refused: expect.stringContaining(reason) }])
    expect(JSON.stringify(result.results)).toContain('unavailable')
    expect(h.runtime.store.tickets.list()).toHaveLength(0)
    expect(h.runtime.store.triggers.disposition(dshTriggerId('bad-target'))?.routedTo).toBeUndefined()
    expect(h.runtime.engine.candidate(dshTriggerId('bad-target'))).toBeUndefined()
  })

  it('identifies each input in a single native turn and resolves explicit board numbers', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('burst')
    const first = human('first', 'Build the login form'), second = human('second', 'Export invoices')
    const cards = (step: PreStepDecision) => step.kind === 'enter'
      ? step.messages.flatMap(message => message.source.kind === 'dsh-superagent' && message.content[0]?.type === 'text'
        ? [JSON.parse(message.content[0].text)] : []) : []
    expect(cards(await h.submitMessage(router, first, { kind: 'enter', messages: [first, second] }))).toMatchObject([
      { kind: 'candidate', trigger_id: dshTriggerId('first') }, { kind: 'queued_candidate', trigger_id: dshTriggerId('second') },
    ])
    const accept = (name: string) => ({ kind: 'accept', title: name, trigger_id: dshTriggerId(name),
      worktree_name: name, acknowledgement: 'Starting ' + name })
    const route = (decisions: object[]) => h.runTool(router.id, 'orchestrator_route', { decisions })
    expect(await route([{ ...accept('first'), workspace_id: 'missing-project' }])).toMatchObject({
      results: [{ refused: expect.stringContaining('workspace') }],
    })
    expect(h.runtime.store.tickets.list()).toHaveLength(0)
    const reply = await route([accept('first'), accept('second')])
    expect(reply.results).toMatchObject([{ decision: 'accept' }, { decision: 'accept' }])
    const tickets = (reply.results as { ticket: { ticket_id: string } }[]).map(item => item.ticket.ticket_id)
    expect(new Set(tickets).size).toBe(2)
    const byNumber = h.runtime.store.tickets.list().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const ambiguous = human('which', 'Change the format')
    await h.submitMessage(router, ambiguous)
    await route([{ kind: 'ignore', trigger_id: dshTriggerId('which'), reason: 'awaiting target clarification' }])
    expect(h.runtime.store.triggers.disposition(dshTriggerId('which'))?.fanout).toEqual([])
    const clarification = human('clarified', 'For SA-2. What is SA-999?')
    expect(cards(await h.submitMessage(router, clarification))).toMatchObject([{ named_tickets: [
      { ref: 'SA-2', ticket_id: byNumber[1]!.id }, { ref: 'SA-999', ticket_id: null },
    ] }])
    await route([{ kind: 'attach', trigger_id: dshTriggerId('which'), ticket_id: byNumber[1]!.id },
      { kind: 'ignore', trigger_id: dshTriggerId('clarified'), reason: 'Target clarified' }])
    expect(h.runtime.store.triggers.disposition(dshTriggerId('which'))?.fanout).toEqual([byNumber[1]!.id])
  })

  it('reports a disabled Forge service before delivering Git work to the Worker', async () => {
    const h = harness = await createHarness(), router = h.createChatSession('missing-forge')
    const target = await h.ctx.workspaceRegistry.create(gitWorkspace(h, 'noforge'))
    const id = await newTicket(h, router, 'needs-forge', target.id)
    await h.runtime.idle()
    expect(h.runtime.store.tickets.get(id)?.assignments.at(-1)?.report).toMatchObject({
      state: 'failed', summary: expect.stringContaining('Change requests & worktrees'),
    })
    expect(h.agents.get(workerSessionId(id))?.inbox.nextTurn).toEqual([])
    expect(execFileSync('git', ['-C', target.path, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).match(/^worktree /gm)).toHaveLength(1)
  })

  it('routes and stops individual tickets in one chat while another project is still provisioning', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('shared')
    const a = await h.ctx.workspaceRegistry.create(gitWorkspace(h, 'login'))
    const b = await h.ctx.workspaceRegistry.create(gitWorkspace(h, 'export'))
    const started = deferred(), release = deferred()
    installForge(h, async (record, save) => {
      if (record.repositoryRoot === a.path) { started.resolve(); await release.promise }
      save()
    })
    const login = await newTicket(h, router, 'login', a.id)
    try {
      await started.promise
      const worker = h.agents.get(workerSessionId(login))!
      expect((await h.submitMessage(worker, human('premature', 'start now'))).kind).toBe('reject')
      const invoice = await newTicket(h, router, 'export', b.id)
      await vi.waitFor(() => {
        const ticket = h.runtime.store.tickets.get(invoice)!
        expect(ticket.execution?.worktree?.path, ticket.assignments.at(-1)?.report?.summary).toBeTruthy()
      })
      const route = (id: string, kind: string, ticket: string) => h.runTool(router.id, 'orchestrator_route', {
        decisions: [{ kind, trigger_id: dshTriggerId(id), ticket_id: ticket, reason: 'User requested stop' }],
      })
      await h.submitMessage(router, human('csv', 'Export as CSV'))
      expect(h.runtime.store.triggers.disposition(dshTriggerId('csv'))?.fanout).toEqual([])
      await route('csv', 'attach', invoice)
      await route('csv', 'attach', invoice)
      expect(await route('csv', 'attach', login)).toMatchObject({ results: [{ refused: expect.any(String) }] })
      expect(h.runtime.store.triggers.disposition(dshTriggerId('csv'))?.fanout).toEqual([invoice])
      await h.submitMessage(router, human('stop-login', 'Stop login'))
      await route('stop-login', 'stop', login)
      expect(await route('stop-login', 'stop', invoice)).toMatchObject({ results: [{ refused: expect.any(String) }] })
      expect(h.runtime.store.tickets.get(invoice)?.ended).toBeUndefined()
    } finally { release.resolve() }
    await h.runtime.idle()
    expect(h.runtime.store.tickets.get(login)?.ended?.outcome).toBe('stopped')
    expect(h.runtime.store.tickets.get(login)?.execution?.worktree?.path).toBeTruthy()
    expect(h.agents.get(workerSessionId(login))?.inbox.nextTurn).toEqual([])
  })

  it.each([true, false])('reconciles a partially recorded checkout without resetting it (ownership recorded=%s)', async recorded => {
    const h = harness = await createHarness(), router = h.createChatSession('recover')
    const target = await h.ctx.workspaceRegistry.create(gitWorkspace(h, 'recover'))
    let path = ''
    const create = installForge(h, async (record, save) => {
      path = record.path
      writeFileSync(join(path, 'unfinished.txt'), 'unfinished')
      if (recorded) save()
      throw new Error('Interrupted before SQLite recorded the checkout')
    })
    const id = await newTicket(h, router, 'recover', target.id)
    await h.runtime.idle()
    expect(h.runtime.store.tickets.get(id)?.execution?.worktree?.path).toBeUndefined()
    await h.runTool(router.id, 'orchestrator_ticket_retry', { ticket_id: id })
    await h.runtime.idle()
    const ticket = h.runtime.store.tickets.get(id)!
    expect(ticket.execution?.worktree?.path, ticket.assignments.at(-1)?.report?.summary).toBe(recorded ? path : undefined)
    expect(ticket.assignments.at(-1)?.report?.state === 'failed').toBe(!recorded)
    expect(create).toHaveBeenCalledTimes(recorded ? 1 : 2)
    expect(execFileSync('git', ['-C', path, 'status', '--porcelain'], { encoding: 'utf8' })).toContain('unfinished.txt')
  })

  function select(h: Harness, router: FakeDshAgent, preset: string) {
    const session = router.session as unknown as { append(type: string, data: { agentPreset: string }): void }
    session.append('agent-preset/selected', { agentPreset: preset })
    h.ctx.emit('agent-preset/selected', router.id, preset)
  }
  function say(session: Session, turn: number, text: string, partial = false) {
    session.append('step/start', { turn, step: 1 })
    session.append('assistant/message', { turn, step: 1, ...(partial ? { interrupted: true as const } : {}),
      message: { id: ('reply-' + turn) as MessageId, role: 'assistant', content: [{ type: 'text', text }],
        source: { kind: 'model', provider: 'test', model: 'test' } },
      stream: [{ type: 'text-chunks', time0: Date.now(), index: 0, dt: [0], texts: [text] }] }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
  }
  it.each([false, true])('relays a native interruption without old or partial output (partial=%s)', async partial => {
    const h = harness = await createHarness()
    const { worker, id, router } = await acceptIn(h, 'alpha')
    const session = worker.session
    session.append('turn/start', { turn: 1 })
    say(session, 1, 'old progress')
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    if (partial) say(session, 2, 'unfinished draft', true)
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    worker.status = 'idle'
    const idle = () => h.ctx.emit('agent/status', { agent: worker, status: 'idle' } as never)
    idle()
    await vi.waitFor(() => expect(JSON.stringify(router.steered)).toContain('turn interrupted'))
    idle()
    await h.runtime.idle()
    expect(JSON.stringify(router.steered)).not.toMatch(/old progress|unfinished draft/)
    expect(router.steered).toHaveLength(1)
    expect(h.runtime.store.tickets.get(id)?.ended).toBeUndefined()
    await h.submitMessage(router, human('stop', 'Stop this ticket'))
    await h.runTool(router.id, 'orchestrator_route', { decisions: [
      { kind: 'stop', ticket_id: id, trigger_id: dshTriggerId('stop'), reason: 'User requested stop' },
    ] })
    idle()
    await h.runtime.idle()
    expect(h.runtime.store.tickets.get(id)?.ended?.outcome).toBe('stopped')
  })

  it('isolates workspace delivery and only replays the current question after a preset switch', async () => {
    const h = harness = await createHarness()
    const a = await acceptIn(h, 'alpha'), b = await acceptIn(h, 'beta')
    expect(a.worker.session.header.cwd).not.toBe(b.worker.session.header.cwd)
    for (const [label, chat] of [['alpha', a], ['beta', b]] as const) {
      expect(h.runtime.store.triggers.get(dshTriggerId(label))?.meta.workspacePath).toBe(chat.cwd)
      expect(chat.worker.session.header.cwd).toBe(h.runtime.store.tickets.get(chat.id)?.execution?.directory)
    }
    const oldRoute = h.tools.get(a.router.id)!.get('orchestrator_route')!
    select(h, a.router, 'standard')
    await expect(async () => oldRoute.execute({}, { signal: new AbortController().signal })).rejects.toThrow('no longer a Superagent Router')
    await h.runTool(a.worker.id, 'orchestrator_report', { state: 'blocked', summary: 'Superseded status' })
    await h.runtime.idle()
    for (const question of ['First question?', 'Replacement question?']) {
      await h.runTool(a.worker.id, 'orchestrator_report', { state: 'progress', summary: question, human_action: question })
      await h.runtime.idle()
    }
    await h.runTool(b.worker.id, 'orchestrator_report', { state: 'ready', summary: 'beta result' })
    await h.runtime.idle()
    expect(JSON.stringify(b.router.steered)).toContain('beta result')
    expect(a.router.steered).toHaveLength(0)
    const current = h.runtime.store.tickets.get(a.id)!.attention!.id
    select(h, a.router, ROUTER_PRESET)
    h.runtime.store.db.prepare("UPDATE effect SET due=0 WHERE kind='relay'").run()
    await h.runtime.effects.idle('relay')
    expect(a.router.steered).toHaveLength(1)
    expect(JSON.stringify(a.router.steered)).toContain('Replacement question?')
    const privateMessage = human('worker-direct', 'Use the alternate port')
    h.ctx.emit('agent/inbox/claimed', { agent: a.worker, message: privateMessage } as never)
    await h.submitMessage(a.worker, privateMessage)
    expect(h.runtime.store.triggers.get(dshTriggerId('worker-direct'))).toBeUndefined()
    expect(h.runtime.store.tickets.get(a.id)?.attention?.id).toBe(current)
  })

  it('handles repeated idle notifications for the same completed Worker turn once', async () => {
    const h = harness = await createHarness()
    const { worker, router } = await acceptIn(h, 'idle-twice')
    worker.session.append('turn/start', { turn: 1 })
    say(worker.session, 1, 'one handoff')
    worker.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    worker.status = 'idle'
    const idle = () => h.ctx.emit('agent/status', { agent: worker, status: 'idle' } as never)
    idle()
    await vi.waitFor(() => expect(router.steered).toHaveLength(1))
    idle()
    await new Promise(resolve => setImmediate(resolve))
    await h.runtime.idle()
    expect(router.steered).toHaveLength(1)
  })

  it('ignores the old idle callback when a newer Worker turn has already completed', async () => {
    const h = harness = await createHarness()
    const { worker, router, id } = await acceptIn(h, 'overlap')
    const hold = deferred<void>()
    vi.spyOn(worker, 'whenIdle').mockImplementationOnce(() => hold.promise)
    const finish = (turn: number, text: string) => {
      worker.status = 'running'
      h.ctx.emit('agent/status', { agent: worker, status: 'running' } as never)
      worker.session.append('turn/start', { turn })
      say(worker.session, turn, text)
      worker.session.append('turn/end', { turn, reason: { kind: 'completed' } })
      worker.status = 'idle'
      h.ctx.emit('agent/status', { agent: worker, status: 'idle' } as never)
    }
    finish(1, 'obsolete output')
    finish(2, 'current output')
    const report = () => h.runtime.store.tickets.get(id)?.assignments.at(-1)?.report?.summary
    try { await vi.waitFor(() => expect(report()).toBe('current output')) } finally { hold.resolve() }
    await new Promise(resolve => setImmediate(resolve))
    await h.runtime.idle()
    expect(report()).toBe('current output')
    expect(JSON.stringify(router.steered)).not.toContain('obsolete output')
  })

  it.each([['\n\n', 'Saved.'], ['\r\n  \r\n', 'Saved.'], ['\n\n', 'First part.\n\nSecond part.']])(
    'recognizes complete receipt paragraphs surrounded by other reply text (%j, %j)', async (separator, receiptText) => {
      const h = harness = await createHarness()
      const router = h.createChatSession('paragraph')
      router.status = 'running'
      const message = { id: 'paragraph', kind: 'reply' as const, channel: dshChannel(router.id), text: receiptText }
      router.session.append('turn/start', { turn: 1 })
      routerToolSession.run(router.id, () => h.runtime.outbox.send(message))
      say(router.session, 1, ['First paragraph.', message.text, 'Final paragraph.'].join(separator))
      await h.ctx.sessions.flush(router.session)
      expect(await verifyDshChannel(h.ctx, h.runtime.store.receipts.get(message.id)!)).toBe('sent')
      expect(router.inbox.nextTurn).toHaveLength(0)
    })

  it('keeps ordinary user input when withdrawn recovery and human messages are claimed together', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('withdraw')
    const message = { id: 'obsolete', kind: 'reply' as const, channel: dshChannel(router.id), text: 'Obsolete question?' }
    h.runtime.outbox.send(message)
    await h.runtime.outbox.sent()
    const recovery = router.inbox.nextTurn.shift()!
    h.runtime.outbox.withdraw(message.id)
    const input = human('new-topic', 'Here is another request.')
    const result = await h.submitMessage(router, recovery, { kind: 'enter', messages: [recovery, input] })
    expect(result.kind === 'enter' && result.messages).toContain(input)
    expect(h.runtime.store.triggers.get(dshTriggerId('new-topic'))).toBeDefined()
    expect(router.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(0)
    expect(h.runtime.outbox.status(message.id)).toBeUndefined()
  })

  it('revalidates a queued worker question at model admission and restores its original destination', async () => {
    const h = harness = await createHarness()
    const { worker, router } = await acceptIn(h, 'inbox')
    await h.runTool(worker.id, 'orchestrator_report', { state: 'progress', summary: 'Question', human_action: 'Which port?' })
    await h.runtime.idle()
    const question = router.inbox.nextStep.shift()!
    select(h, router, 'standard')
    const ordinary = human('normal-chat', 'Ordinary chat')
    const decision = await h.submitMessage(router, question, { kind: 'enter', messages: [question, ordinary] })
    expect(decision).toEqual({ kind: 'enter', messages: [ordinary] })
    expect(h.runtime.store.triggers.get(dshTriggerId('normal-chat'))).toBeUndefined()
    await h.runtime.effects.idle('relay')
    select(h, router, ROUTER_PRESET)
    h.runtime.store.db.exec("UPDATE effect SET due=0 WHERE kind='relay'")
    await h.runtime.effects.idle('relay')
    const restored = router.inbox.nextStep.shift()!
    expect(restored.id).toBe(question.id)
    expect((await h.submitMessage(router, restored)).kind).toBe('enter')
    expect(router.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.id === question.id)).toHaveLength(1)
  })

  it('delivers B while A is stuck reading persistent history', async () => {
    const h = harness = await createHarness()
    const a = h.createChatSession('slow-receipt'), b = h.createChatSession('free-receipt')
    const gate = deferred<void>(), started = deferred<void>()
    const original = h.ctx.sessionPersistence.open.bind(h.ctx.sessionPersistence)
    vi.spyOn(h.ctx.sessionPersistence, 'open').mockImplementation(async (...args) => {
      if (args[0] === a.id) { started.resolve(); await gate.promise }
      return original(...args)
    })
    const send = (router: FakeDshAgent) => h.runtime.outbox.send({
      id: router.id, kind: 'reply', text: 'Delivered to ' + router.id, channel: dshChannel(router.id),
    })
    send(a)
    await started.promise
    try {
      send(b)
      await vi.waitFor(() => expect(b.inbox.nextTurn).toHaveLength(1))
      let finished = false
      const ownReceipt = h.runtime.outbox.sent(b.id).then(() => { finished = true })
      await vi.waitFor(() => expect(finished).toBe(true))
      await ownReceipt
      expect(a.inbox.nextTurn).toHaveLength(0)
    } finally {
      gate.resolve()
      await h.runtime.outbox.sent()
    }
  })

  it('retries a claimed relay rejected by the host and drops a superseded question already in the inbox', async () => {
    const h = harness = await createHarness()
    const { router, worker } = await acceptIn(h, 'rejected')
    const ask = async (question: string) => {
      await h.runTool(worker.id, 'orchestrator_report', { state: 'progress', summary: question, human_action: question })
      await h.runtime.idle()
    }
    await ask('First question?')
    const first = router.inbox.nextStep.shift()!
    expect(await h.submitMessage(router, first, { kind: 'reject' })).toEqual({ kind: 'reject' })
    expect(h.runtime.effects.pending('relay')).toBe(true)
    h.runtime.store.db.exec("UPDATE effect SET due=0 WHERE kind='relay'")
    await h.runtime.effects.idle('relay')
    const retry = router.inbox.nextStep.shift()!
    expect(retry.id).toBe(first.id)
    await ask('Second question?')
    expect(await h.submitMessage(router, retry)).toEqual({ kind: 'reject' })
    const current = router.inbox.nextStep.shift()!
    await h.submitMessage(router, current)
    const seen = router.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id] : [])
    expect(seen).not.toContain(first.id)
    expect(seen.filter(id => id === current.id)).toHaveLength(1)
  })

  it('replays a lost inbox after restart and skips a relay already committed to the same session', async () => {
    const sid = SessionId('cold-inbox')
    const committed = 'cold-inbox:committed', lost = 'cold-inbox:lost', later = 'cold-inbox:later'
    const session = Session.create(sid, [], { id: sid, version: SESSION_FORMAT_VERSION, isSeeded: false,
      createdAt: Date.now(), agentPreset: ROUTER_PRESET })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', { id: messageId(key(committed)), role: 'user',
      content: [{ type: 'text', text: 'Already seen' }], source: { kind: 'dsh-superagent', form: 'relay' } }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const h = harness = await createHarness({
      persisted: new Map([[sid, [...session.snapshotEvents()]]]),
      beforeOpen(stateDir) {
        const store = new Store(join(stateDir, 'orchestrator.sqlite'))
        try {
          for (const [requestId, sequence] of [[later, 3], [committed, 1], [lost, 2]] as const) store.set(KV.sessions.queuedRelay(messageId(key(requestId))),
            { requestId, sequence, payload: { sessionId: sid, text: requestId === lost ? 'Recover this' : 'Already seen' } })
        } finally { store.close() }
      },
    })
    await h.runtime.effects.idle('relay')
    expect(h.agents.get(sid)?.steered.map(item => item.id)).toEqual([messageId(key(lost)), messageId(key(later))])
    expect(h.runtime.store.get(KV.sessions.queuedRelay(messageId(key(committed))))).toBeUndefined()
  })

  it('routes an explicitly addressed cross-workspace note to its worker and the result to its originating Router', async () => {
    const h = harness = await createHarness()
    const a = await acceptIn(h, 'one'), b = await acceptIn(h, 'two')
    await h.runTool(a.router.id, 'orchestrator_ticket_note', { ticket_id: b.id, text: 'Shared observation' })
    await h.runtime.idle()
    const notes = (id: string) => h.runtime.store.tickets.get(id)!.inputs.filter(input => input.kind === 'note')
    expect(notes(b.id)).toContainEqual(expect.objectContaining({ text: 'Shared observation' }))
    expect(notes(a.id)).toHaveLength(0)
    await h.runTool(b.worker.id, 'orchestrator_report', { state: 'ready', summary: 'Addressed result' })
    await h.runtime.idle()
    expect(JSON.stringify(b.router.steered)).toContain('Addressed result')
    expect(JSON.stringify(a.router.steered)).not.toContain('Addressed result')
  })

  it('publishes one result per assignment when the Router would paraphrase it or retry with different text', async () => {
    const h = harness = await createHarness()
    const { router, worker, id } = await acceptIn(h, 'beta')
    const reply = h.tools.get(router.id)!.get('orchestrator_reply')!
    const ack = h.runtime.store.receipts.waiting().find(receipt => receipt.kind === 'acknowledgement')!
    router.status = 'idle'
    await verifyDshChannel(h.ctx, ack)
    await h.submitMessage(router, router.inbox.nextTurn.find(message => message.id.endsWith(ack.id))!)
    await h.ctx.sessions.flush(router.session)
    h.runtime.store.db.exec("UPDATE effect SET due=0 WHERE kind='reply'")
    await h.runtime.outbox.sent()
    expect(h.runtime.outbox.status(ack.id)).toBe('sent')
    const completed = 'Beta completed.'
    for (const round of [1, 2]) {
      if (round === 2) {
        await h.submitMessage(router, human('resume-beta', 'Update Beta'))
        await h.runTool(router.id, 'orchestrator_route', { decisions: [{
          kind: 'attach', ticket_id: id, trigger_id: dshTriggerId('resume-beta'),
        }] })
        await h.runtime.idle()
      }
      await h.runTool(worker.id, 'orchestrator_report', { state: 'ready', summary: completed })
      await h.runtime.idle()
      expect(JSON.stringify(router.injected)).not.toContain('ticket_ended')
      const concludeTurn = vi.fn()
      router.status = 'running'
      for (const text of [completed, 'Beta is done.']) {
        await reply.execute({ purpose: 'result', ticket_id: id, text }, { signal: new AbortController().signal, concludeTurn })
      }
      expect(concludeTurn).toHaveBeenCalledTimes(2)
      const pending = h.runtime.store.receipts.waiting().filter(receipt => receipt.kind === 'reply')
      expect(pending).toHaveLength(1)
      const receipt = pending[0]!
      expect(receipt.text).toBe(completed)
      router.status = 'idle'
      await verifyDshChannel(h.ctx, receipt)
      const recovery = router.inbox.nextTurn.find(item => item.id.endsWith(receipt.id))!
      await h.submitMessage(router, recovery)
      await h.submitMessage(router, recovery)
      await h.ctx.sessions.flush(router.session)
      expect(await verifyDshChannel(h.ctx, receipt)).toBe('sent')
      const visible = router.session.snapshotEvents().filter(event => event.type === 'assistant/message'
        && event.data.message.content.some(block => block.type === 'text' && block.text === completed))
      expect(visible).toHaveLength(round)
      h.runtime.store.db.exec("UPDATE effect SET due=0 WHERE kind='reply'")
      await h.runtime.outbox.sent()
    }
  })

  it('only confirms a complete reply after the receipt cursor in the originating turn', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('receipt-turn')
    const message = { id: 'repeat', kind: 'reply' as const, channel: dshChannel(router.id), text: 'Repeated text' }
    const s = router.session
    s.append('turn/start', { turn: 1 })
    say(s, 1, message.text)
    s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    s.append('turn/start', { turn: 2 })
    router.status = 'running'
    routerToolSession.run(router.id, () => h.runtime.outbox.send(message))
    await h.ctx.sessions.flush(s)
    await h.runtime.outbox.sent()
    const receipt = h.runtime.store.receipts.get(message.id)!
    expect(receipt).toMatchObject({ status: 'pending', router: { turn: 2, received: true } })
    say(s, 2, message.text, true)
    await h.ctx.sessions.flush(s)
    expect(await verifyDshChannel(h.ctx, receipt)).toBe('received')
    s.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    s.append('turn/start', { turn: 3 })
    say(s, 3, message.text)
    await h.ctx.sessions.flush(s)
    expect(await verifyDshChannel(h.ctx, receipt)).toBe('received')
  })

  it('holds an already queued recovery through a pause and publishes it once after resume', async () => {
    const h = harness = await createHarness()
    const router = h.createChatSession('paused-recovery')
    const message = { id: 'pause', kind: 'reply' as const, channel: dshChannel(router.id), text: 'Result' }
    h.runtime.outbox.send(message)
    await h.runtime.outbox.sent()
    const settings = h.runtime.store.settings()
    h.runtime.store.saveSettings({ ...settings, paused: true })
    const query = () => router.session.snapshotEvents().filter(event => event.type === 'assistant/message')
    await h.submitMessage(router, router.inbox.nextTurn.shift()!)
    expect(query()).toHaveLength(0)
    expect(h.runtime.outbox.status(message.id)).toBe('pending')
    h.runtime.store.saveSettings(settings)
    router.status = 'idle'
    h.runtime.store.db.exec("UPDATE effect SET due=0 WHERE kind='reply'")
    await h.runtime.outbox.sent()
    await h.submitMessage(router, router.inbox.nextTurn.shift()!)
    expect(query()).toHaveLength(1)
    expect(await verifyDshChannel(h.ctx, message)).toBe('sent')
  })

  it.each([false, true])('ignores a delayed gone response after withdrawal (replacement=%s)', async replace => {
    const h = harness = await createHarness()
    const router = h.createChatSession('withdraw-race')
    const old = { id: 'same-id', kind: 'reply' as const, channel: dshChannel(router.id), text: 'Old question?' }
    const hold = deferred<void>(), started = deferred<void>()
    vi.spyOn(h.runtime.sources, 'send').mockImplementationOnce(async () => {
      started.resolve()
      await hold.promise
      return 'gone'
    })
    h.runtime.outbox.send(old)
    await started.promise
    h.runtime.outbox.withdraw(old.id)
    if (replace) h.runtime.outbox.send({ ...old, text: 'New question?' })
    hold.resolve()
    await h.runtime.outbox.sent()
    expect(h.runtime.outbox.status(old.id)).toBe(replace ? 'pending' : undefined)
    if (replace) expect(h.runtime.store.receipts.get(old.id)?.text).toBe('New question?')
  })

  it('settles channel receipts via verifyDshChannel for live, persisted, archived, and deleted sessions', async () => {
    harness = await createHarness()
    const { ctx } = harness
    const router = harness.createChatSession('router-out')

    const message = {
      id: 'out-1',
      channel: dshChannel('router-out'),
      text: '已完成处理。',
      kind: 'reply' as const,
      ticketId: 't-1',
    }
    harness.runtime.outbox.send(message)
    await harness.runtime.outbox.sent()
    expect(harness.runtime.outbox.status(message.id)).toBe('pending')
    const pending = router.inbox.nextTurn.shift()!
    expect(pending.id).toContain(message.id)
    await harness.submitMessage(router, pending)
    expect(await verifyDshChannel(ctx, message)).toBe('sent')
    await harness.submitMessage(router, pending)
    expect(router.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)

    // Cold persisted session (not live in memory) also settles as 'sent'.
    harness.agents.delete('router-out')
    vi.spyOn(ctx.sessions, 'get').mockReturnValue(undefined)
    expect(await verifyDshChannel(ctx, message)).toBe('sent')

    // Archived session settles as 'gone'.
    harness.archived.push(SessionId('router-out'))
    expect(await verifyDshChannel(ctx, { ...message, id: 'out-2' })).toBe('gone')

    // Missing / deleted session settles as 'gone'.
    expect(await verifyDshChannel(ctx, { ...message, id: 'out-3', channel: dshChannel('router-deleted') })).toBe('gone')
  })

  it('passes real Format-v4 strict cold-parse validation on a Superagent Router session log', () => {
    const sid = SessionId('router-v4-cold')
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: 1_760_000_000_000,
      cwd: tmpdir(),
      isSeeded: false,
      agentPreset: ROUTER_PRESET,
    }
    const session = Session.create(sid, undefined, header)

    const userMsg: UserMessage = {
      id: 'user-msg-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Create hello.txt' }],
      source: { kind: 'user' },
    }
    const noticeMsg: UserMessage = {
      id: 'notice-msg-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: '{"kind":"candidate"}' }],
      source: { kind: 'dsh-superagent', form: 'notice', summary: 'Candidate' } as never,
    }
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [userMsg] })
    session.append('turn/start', { turn: 1 })
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('user/message', userMsg, { surfaceOp: 'append' })
    session.append('user/message', noticeMsg, { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'asst-msg-1' as MessageId,
        role: 'assistant',
        content: [{ type: 'text', text: '收到，已为您派发执行器创建 hello.txt。' }],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
      },
      stream: [{ type: 'text-chunks', time0: 1_760_000_001_000, index: 0, dt: [0], texts: ['收到，已为您派发执行器创建 hello.txt。'] }],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const formatHeader: SessionFormatHeader = {
      version: header.version,
      id: header.id,
      createdAt: header.createdAt,
      ...(header.cwd ? { cwd: header.cwd } : {}),
      isSeeded: header.isSeeded,
      delegationDepth: 0,
      ...(header.agentPreset ? { agentPreset: header.agentPreset } : {}),
    }
    const encodedHeader = sessionFormatCatalog.encodeCurrentHeader(formatHeader, 0)
    const encodedRows = session.snapshotEvents().map(event =>
      sessionFormatCatalog.encodeCurrentEvent(event as unknown as SessionFormatEvent))

    const restore = sessionFormatCatalog.createRestore(encodedHeader, { recovery: 'strict', validation: 'current' })
    for (const row of encodedRows) restore.decodeRow(row)
    const artifact = restore.finish()

    validateStoredEvents(
      artifact.header as unknown as SessionHeader,
      [...artifact.events] as unknown as SessionEvent[],
    )
    const restored = Session.fromRestore(
      SessionId(artifact.header.id),
      artifact.events as unknown as SessionEvent[],
      artifact.header as unknown as SessionHeader,
      SessionLogOffset(artifact.inheritedEventCount),
      'detached',
    )
    expect(restored.surface.nodes).toHaveLength(3)
  })
})
