/** Built-in DSH Router Source tests: default policy seeding, synchronous decoration, inline pre-step candidate/follow-up injection, multi-session relays, and Format-v4 cold restore. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import type { SessionFormatEvent, SessionFormatHeader } from '@deepseek-ai/dsh-session-format'
import { SessionPersistenceNotFoundError, validateStoredEvents } from '@deepseek-ai/dsh-session-persistence'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Runtime } from '../src/app/runtime.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { workerGitConfig } from '../src/infra/environment.ts'
import {
  ROUTER_PRESET, SOURCE, dshChannel, dshThreadKey, dshTriggerId, verifyDshChannel,
} from '../src/sources/dsh.ts'
import { testMachine } from './fixtures/deployment.ts'

interface FakeTool {
  name: string
  execute: (args: unknown, execution: { signal: AbortSignal }) => Promise<unknown>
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

async function createHarness(options: { stateDir?: string } = {}): Promise<Harness> {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'dsh-source-'))
  const workspaceDir = mkdtempSync(join(tmpdir(), 'dsh-ws-'))
  const ctx = new Context()
  const archived: SessionId[] = []
  const persisted = new Map<string, SessionEvent[]>()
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
    spawn: (spec: { argv: readonly string[] }) => {
      const argv = [...spec.argv]
      if (argv[0] === 'cmd.exe' && argv[1] === '/d' && argv[2] === '/c') argv.splice(0, 3)
      while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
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
    sessions: sessionsService,
    llm: { resolveCallConfig: async (value: unknown) => value },
    workspaceRegistry,
    sessionController,
    sessionPersistence,
    permissionPresets: { set: () => {} },
    subprocess,
    webServer: { host: '127.0.0.1', port: 3082, register: () => () => {} },
  })) ctx.reflect.provide(name, service)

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

  it('fans out follow-ups inline to the live Ticket and routes worker relays strictly back to each Ticket\'s own Router Session', async () => {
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

    // Follow-up in routerA attaches inline follow_up notice and fans out directly to ticketA without starting an Eval.
    const followDecision = await harness.submitMessage(routerA, {
      id: 'a-2' as MessageId, role: 'user', content: [{ type: 'text', text: 'Also align the icon' }], source: { kind: 'user' },
    })
    const followMessages = followDecision.kind === 'enter' ? followDecision.messages : []
    expect(followMessages).toHaveLength(2)
    expect(JSON.parse(followMessages[1]!.content[0]!.type === 'text' ? followMessages[1]!.content[0]!.text : '{}')).toMatchObject({
      kind: 'follow_up',
      trigger_id: dshTriggerId('a-2'),
    })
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
    const resumed = runtime.store.tickets.get(ticketA)!
    expect(resumed.ended).toBeUndefined()
    expect(resumed.inputs.some(input => input.kind === 'resumed')).toBe(true)
    void ticketB
  })

  it('settles channel receipts via verifyDshChannel for live, persisted, archived, and deleted sessions', async () => {
    harness = await createHarness()
    const { ctx } = harness
    harness.createChatSession('router-out')

    const message = {
      id: 'out-1',
      channel: dshChannel('router-out'),
      text: '已完成处理。',
      kind: 'reply' as const,
      ticketId: 't-1',
    }
    expect(await verifyDshChannel(ctx, message)).toBe('sent')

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
