/** DSH internal Source tests: policy default seeding, inbound/outbound pre-step hooks, idempotent replies, follow-ups, and real Format-v4 cold restore. */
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
import { overview } from '../src/app/views/overview.ts'
import { executorLoad } from '../src/app/views/tickets.ts'
import { key } from '../src/core/index.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { workerGitConfig } from '../src/infra/environment.ts'
import { policyVersion } from '../src/policy.ts'
import {
  CHANNEL_SOURCE_KIND, CHAT_PRESET, SOURCE, createDshKind, dshAssistantMessageId, dshChannel, dshChannelInboxId, dshKind, dshThreadKey,
  dshTriggerId, hasReplyInSession, installDshSource, sendDshReply,
} from '../src/sources/dsh.ts'
import { sourceContext } from '../src/sources/host.ts'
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
}

interface Harness {
  ctx: Context
  runtime: Runtime
  stateDir: string
  workspaceDir: string
  archived: SessionId[]
  persisted: Map<string, SessionEvent[]>
  flushed: SessionId[]
  agents: Map<string, FakeDshAgent>
  tools: Map<string, Map<string, FakeTool>>
  createChatSession(id: string, options?: { preset?: string; cwd?: string; workspaceId?: string }): FakeDshAgent
  submitMessage(agent: FakeDshAgent, message: UserMessage, downstream?: PreStepDecision): Promise<PreStepDecision>
  runTool(sessionId: string, name: string, args: unknown): Promise<Record<string, unknown>>
  unregisterDsh(): void
  stop(): Promise<void>
}

async function createHarness(options: { stateDir?: string; registerDsh?: boolean } = {}): Promise<Harness> {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'dsh-source-'))
  const workspaceDir = mkdtempSync(join(tmpdir(), 'dsh-ws-'))
  const ctx = new Context()
  const archived: SessionId[] = []
  const persisted = new Map<string, SessionEvent[]>()
  const flushed: SessionId[] = []
  const agents = new Map<string, FakeDshAgent>()
  const liveSessions = new Map<string, Session>()
  const tools = new Map<string, Map<string, FakeTool>>()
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
    agentCtx.reflect.provide('systemPrompt', { section: () => () => {} })

    let selected: { provider: string; model: string } | undefined
    const inbox = {
      nextTurn: [] as UserMessage[],
      nextStep: [] as UserMessage[],
      remove: (messageId: string) => [inbox.nextTurn, inbox.nextStep].some(list => {
        const index = list.findIndex(item => item.id === messageId)
        if (index >= 0) list.splice(index, 1)
        return index >= 0
      }),
    }
    let idlePromise = Promise.resolve()

    const agent: FakeDshAgent = {
      id: sid,
      ctx: agentCtx,
      session,
      restrictions,
      model: {
        current: () => selected,
        select: value => { selected = value },
      },
      inbox,
      status: 'idle',
      followup: message => {
        inbox.nextTurn.push(message)
        if (opts.preset === CHAT_PRESET) {
          // Simulate agent-loop draining a queued followup turn on CHAT_PRESET sessions.
          idlePromise = idlePromise.then(async () => {
            const next = inbox.nextTurn.shift()
            if (!next) return
            await runPreStep(agent, next)
          })
        } else {
          agent.status = 'running'
        }
      },
      steer: message => { inbox.nextStep.push(message); agent.status = 'running' },
      inject: () => {},
      cancel: () => {},
      whenIdle: async () => { await idlePromise },
    }
    agents.set(id, agent)
    return agent
  }

  // Track pre-step waterfall listeners installed via ctx.on('agent/pre-step', ...)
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
      modelSelection: agent.model.current() ?? { provider: 'dsh-superagent', model: 'channel' },
    }
    let index = 0
    const next = async (): Promise<PreStepDecision> => {
      const listener = preStepListeners[index++]
      if (!listener) return downstream
      return listener(packet, next)
    }
    const decision = await next()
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

  const agentsService = {
    get: (id: string) => agents.get(id),
    list: () => [...agents.values()],
  }
  const sessionsService = {
    get: (id: string) => liveSessions.get(id),
    flush: async (session: Session) => {
      flushed.push(session.id)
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
        const resumed = makeAgent(id, { preset: CHAT_PRESET, cwd: workspaceDir })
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

  let disposeDsh = () => {}
  if (options.registerDsh !== false) {
    const kind = createDshKind(ctx)
    const unregister = runtime.sources.register(kind)
    const uninstall = installDshSource(ctx, sourceContext(runtime, kind))
    disposeDsh = () => { uninstall(); unregister() }
  }

  const createChatSession = (id: string, opts: { preset?: string; cwd?: string; workspaceId?: string } = {}) => {
    const preset = opts.preset ?? CHAT_PRESET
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
    flushed,
    agents,
    tools,
    createChatSession,
    submitMessage: runPreStep,
    runTool,
    unregisterDsh: disposeDsh,
    stop: async () => {
      disposeDsh()
      await runtime.stop()
      rmSync(workspaceDir, { recursive: true, force: true })
      if (!options.stateDir) rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

describe('DSH internal Source', () => {
  let harness: Harness | undefined
  afterEach(async () => {
    await harness?.stop()
    harness = undefined
    vi.restoreAllMocks()
  })

  it('seeds local as the default allowed DSH sender on a fresh store without bumping policy revision, and never re-seeds after a policy save', async () => {
    harness = await createHarness({ registerDsh: false })
    const { runtime, ctx } = harness
    expect(runtime.store.blockRevision('policy')).toBe(0)
    expect(runtime.store.settings().policy.sources).toEqual({})

    const kind = createDshKind(ctx)
    let unregister = runtime.sources.register(kind)
    expect(runtime.store.settings().policy.sources.dsh?.allowed).toEqual([{ id: 'local', name: 'Local' }])
    expect(runtime.store.blockRevision('policy')).toBe(0)

    const problems = () => overview(
      { store: runtime.store, sources: runtime.sources, links: runtime.links() },
      runtime.health,
      policyVersion(runtime.store.settings()),
      executorLoad(runtime.store, runtime.executor.activeCount()),
    ).problems
    expect(problems()).not.toContainEqual({ kind: 'no-allowed' })

    // Operator explicitly removes DSH allowed senders and saves the policy block.
    const policy = runtime.store.settings().policy
    await runtime.settings.save('policy', { ...policy, sources: {} }, runtime.store.blockRevision('policy'), 'panel')
    expect(runtime.store.blockRevision('policy')).toBe(1)
    expect(problems()).toContainEqual({ kind: 'no-allowed' })

    // Re-registering dshKind after an explicit policy save must NOT re-seed `local`.
    unregister()
    unregister = runtime.sources.register(kind)
    expect(runtime.store.settings().policy.sources.dsh).toBeUndefined()
    expect(problems()).toContainEqual({ kind: 'no-allowed' })
    unregister()
  })

  it('translates user messages into idempotent Triggers, populates DSH_SUPERAGENT_DSH_WORKSPACE, appends no system/message, and respects upstream pre-step rejection', async () => {
    harness = await createHarness()
    const { runtime, workspaceDir } = harness
    const chat = harness.createChatSession('chat-1', { cwd: workspaceDir })

    expect(chat.restrictions).toEqual([{ allow: [] }])
    expect(chat.model.current()).toEqual({ provider: 'dsh-superagent', model: 'channel' })

    const userMsg: UserMessage = {
      id: 'u-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Create hello.txt in this workspace' }],
      source: { kind: 'user' },
    }
    const decision = await harness.submitMessage(chat, userMsg)
    expect(decision).toEqual({ kind: 'enter', messages: [] })

    // Surface contains user/message and ZERO system/message events.
    const events = chat.session.snapshotEvents()
    expect(events.some(event => event.type === 'system/message')).toBe(false)
    expect(events.filter(event => event.type === 'user/message')).toHaveLength(1)
    expect(harness.flushed).toContain(chat.id)

    // Trigger is stored with exact deterministic ID, channel, and workspace metadata.
    const triggerId = dshTriggerId('u-1')
    const stored = runtime.store.triggers.get(triggerId)
    expect(stored).toMatchObject({
      id: triggerId,
      source: SOURCE,
      threads: [{ source: SOURCE, id: 'chat-1' }],
      actor: { source: SOURCE, id: 'local' },
      human: true,
      addressed: 'direct',
      text: 'Create hello.txt in this workspace',
      channel: dshChannel('chat-1'),
      meta: { sessionId: 'chat-1', messageId: 'u-1', workspaceId: 'ws-user', workspacePath: workspaceDir },
    })

    // Re-submitting the same message ID is deduplicated by the Engine.
    const dup = runtime.receive(stored!)
    expect(dup).toBe('duplicate')

    // Pump passes so Eval starts, then accept the trigger and verify DSH_SUPERAGENT_DSH_WORKSPACE is populated.
    await runtime.pump()
    const routed = await harness.runTool(runtime.masterId, 'orchestrator_route', {
      decisions: [{ kind: 'accept', trigger_id: triggerId, title: 'Create hello.txt', worktree_name: 'create-hello', acknowledgement: '收到，开始处理。' }],
    }) as { results: { ticket?: { ticket_id: string } }[] }
    const ticketId = routed.results[0]!.ticket!.ticket_id
    const ticket = runtime.store.tickets.get(ticketId)!
    const env = runtime.ticketEnvironment(ticket)
    expect(env.find(item => item.key === 'DSH_SUPERAGENT_DSH_WORKSPACE')?.value).toBe(workspaceDir)

    // Upstream rejection (e.g. ArchivedSessionGate) must short-circuit without mutating session or creating a Trigger.
    const beforeEvents = chat.session.seq
    const rejectedMsg: UserMessage = {
      id: 'u-rejected' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Should be rejected' }],
      source: { kind: 'user' },
    }
    const rejected = await harness.submitMessage(chat, rejectedMsg, { kind: 'reject' })
    expect(rejected).toEqual({ kind: 'reject' })
    expect(chat.session.snapshotEvents().slice(beforeEvents).some(e => e.type === 'user/message')).toBe(false)
    expect(runtime.store.triggers.get(dshTriggerId('u-rejected'))).toBeUndefined()

    // Non-CHAT_PRESET sessions pass through untouched.
    const standard = harness.createChatSession('std-1', { preset: 'standard', cwd: workspaceDir })
    const stdMsg: UserMessage = { id: 'u-std' as MessageId, role: 'user', content: [{ type: 'text', text: 'Normal chat' }], source: { kind: 'user' } }
    const passed = await harness.submitMessage(standard, stdMsg)
    expect(passed).toEqual({ kind: 'enter', messages: [stdMsg] })
    expect(runtime.store.triggers.get(dshTriggerId('u-std'))).toBeUndefined()
  })

  it('fans out human follow-ups on the same DSH conversation directly to the live Ticket, and resumes after ready', async () => {
    harness = await createHarness()
    const { runtime } = harness
    const chat = harness.createChatSession('chat-follow')

    await harness.submitMessage(chat, {
      id: 'm-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Fix the header' }],
      source: { kind: 'user' },
    })
    const firstId = dshTriggerId('m-1')
    await runtime.pump()
    const routed = await harness.runTool(runtime.masterId, 'orchestrator_route', {
      decisions: [{ kind: 'accept', trigger_id: firstId, title: 'Fix header', worktree_name: 'fix-header', acknowledgement: '收到，开始修复表头。' }],
    }) as { results: { ticket?: { ticket_id: string } }[] }
    const ticketId = routed.results[0]!.ticket!.ticket_id
    await runtime.pump()
    await runtime.idle()

    // Follow-up message while ticket is open fans out directly without queuing a new Eval.
    await harness.submitMessage(chat, {
      id: 'm-2' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Also align the icon' }],
      source: { kind: 'user' },
    })
    const secondId = dshTriggerId('m-2')
    const thread = runtime.store.threads.get(dshThreadKey('chat-follow'))!
    expect(thread.pending).not.toContain(secondId)
    expect(thread.evaluating).toBeUndefined()
    expect(runtime.store.tickets.get(ticketId)!.inputs.some(input => input.kind === 'trigger' && input.triggerId === secondId)).toBe(true)

    // Worker reports ready -> without bound threads, ticket ends as completed.
    await runtime.pump()
    await runtime.idle()
    const workerId = workerSessionId(ticketId)
    await harness.runTool(workerId, 'orchestrator_report', { state: 'ready', summary: 'Header fixed and verified.' })
    expect(runtime.store.tickets.get(ticketId)!.ended?.outcome).toBe('completed')

    // Human follow-up after completion resumes the ticket.
    await harness.submitMessage(chat, {
      id: 'm-3' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'One more tweak please' }],
      source: { kind: 'user' },
    })
    await runtime.pump()
    const resumed = runtime.store.tickets.get(ticketId)!
    expect(resumed.ended).toBeUndefined()
    expect(resumed.inputs.some(input => input.kind === 'resumed')).toBe(true)
  })

  it('delivers outbound replies idempotently as assistant/message, survives retries without duplication, and returns gone for archived or deleted sessions', async () => {
    harness = await createHarness()
    const { ctx, runtime } = harness
    const chat = harness.createChatSession('chat-out')

    const message = {
      id: 'out-1',
      channel: dshChannel('chat-out'),
      text: '收到，已经开始处理。',
      kind: 'reply' as const,
      ticketId: 't-1',
    }

    // First send writes step/start -> assistant/message -> step/end and creates no Trigger.
    expect(await sendDshReply(ctx, message)).toBe('sent')
    expect(hasReplyInSession(chat.session, 'out-1')).toBe(true)
    const assistantEvents = chat.session.snapshotEvents().filter(event => event.type === 'assistant/message')
    expect(assistantEvents).toHaveLength(1)
    expect(assistantEvents[0]!.data.message.id).toBe(dshAssistantMessageId('out-1'))
    expect(runtime.store.triggers.get(dshTriggerId(dshChannelInboxId('out-1')))).toBeUndefined()

    // Live retry is a no-op and does not duplicate.
    expect(await sendDshReply(ctx, message)).toBe('sent')
    expect(chat.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)

    // Cold retry after simulated restart checks persisted log and returns 'sent' without waking or duplicating.
    const resolveSpy = vi.spyOn(ctx.sessionController, 'resolveAgent')
    harness.agents.delete('chat-out')
    vi.spyOn(ctx.sessions, 'get').mockReturnValue(undefined)
    expect(await sendDshReply(ctx, message)).toBe('sent')
    expect(resolveSpy).not.toHaveBeenCalled()

    // Archived session returns 'gone'.
    harness.archived.push(SessionId('chat-out'))
    expect(await sendDshReply(ctx, { ...message, id: 'out-2' })).toBe('gone')

    // Missing / deleted session returns 'gone'.
    expect(await sendDshReply(ctx, { ...message, id: 'out-3', channel: dshChannel('chat-deleted') })).toBe('gone')

    // createDshConversation creates a CHAT_PRESET session in the preferred user workspace.
    const created = await runtime.createDshConversation({})
    const createdAgent = harness.agents.get(created.sessionId)!
    expect(createdAgent.session.header.agentPreset).toBe(CHAT_PRESET)
    expect(createdAgent.session.header.cwd).toBe(harness.workspaceDir)
  })

  it('keeps the main Session singleton masterId across restarts on the same stateDir', async () => {
    const sharedDir = mkdtempSync(join(tmpdir(), 'dsh-master-'))
    try {
      const first = await createHarness({ stateDir: sharedDir })
      const firstMasterId = first.runtime.masterId
      await first.stop()

      const second = await createHarness({ stateDir: sharedDir })
      expect(second.runtime.masterId).toBe(firstMasterId)
      await second.stop()
    } finally {
      rmSync(sharedDir, { recursive: true, force: true })
    }
  })

  it('passes real Format-v4 strict cold-parse validation on a 2-turn inbound + outbound session log', () => {
    const sid = SessionId('chat-v4-cold')
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: 1_760_000_000_000,
      cwd: tmpdir(),
      isSeeded: false,
      agentPreset: CHAT_PRESET,
    }
    const session = Session.create(sid, undefined, header)

    // Turn 1: inbound user prompt (dsh-agent-loop inbox splice + turn/start + pre-step user/message + turn/end).
    const userMsg: UserMessage = {
      id: 'user-msg-1' as MessageId,
      role: 'user',
      content: [{ type: 'text', text: 'Create hello.txt' }],
      source: { kind: 'user' },
    }
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [userMsg] })
    session.append('turn/start', { turn: 1 })
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('user/message', userMsg, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Turn 2: outbound channel reply via agent.followup + pre-step step/start + assistant/message + step/end + turn/end.
    const outboundId = 'reply-1'
    const channelMsg: UserMessage = {
      id: dshChannelInboxId(outboundId),
      role: 'user',
      content: [{ type: 'text', text: 'Done: created hello.txt' }],
      source: { kind: CHANNEL_SOURCE_KIND } as never,
    }
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [channelMsg] })
    session.append('turn/start', { turn: 2 })
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: {
        id: dshAssistantMessageId(outboundId),
        role: 'assistant',
        content: [{ type: 'text', text: 'Done: created hello.txt' }],
        source: { kind: 'model', provider: 'dsh-superagent', model: 'channel' },
      },
      stream: [{ type: 'text-chunks', time0: 1_760_000_001_000, index: 0, dt: [0], texts: ['Done: created hello.txt'] }],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step: 1 })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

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

    expect(restored.surface.nodes).toHaveLength(2)
    expect(restored.deriveMessages()).toEqual([
      expect.objectContaining({ id: 'user-msg-1', role: 'user', content: [{ type: 'text', text: 'Create hello.txt' }] }),
      expect.objectContaining({ id: dshAssistantMessageId(outboundId), role: 'assistant', content: [{ type: 'text', text: 'Done: created hello.txt' }] }),
    ])
  })
})
