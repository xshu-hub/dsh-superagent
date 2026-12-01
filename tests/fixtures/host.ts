/**
 * In-memory DSH host fixture running a configured Runtime with a Router session (`router-main`),
 * a test chat SourceKind (`feishu`), allowed member Alice (`ou_alice`), listened chat `oc_team`, and `auto` eval mode.
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi, type Mock } from 'vitest'
import { z } from 'zod'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { Runtime } from '../../src/app/runtime.ts'
import { ROUTER_PRESET } from '../../src/app/sessions.ts'
import { Store } from '../../src/app/store.ts'
import { Commands } from '../../src/infra/commands.ts'
import { workerGitConfig } from '../../src/infra/environment.ts'
import { key, type OutboundMessage, type Trigger } from '../../src/core/index.ts'
import type { SourceKind } from '../../src/sources/kind.ts'
import { testMachine } from './deployment.ts'

export const ROUTER_ID = 'router-main'
export const MEMBER = 'ou_alice'
export const CHAT = 'oc_team'

export type TestChatConfig = {
  chats: { chatId: string; listen: 'mentions' | 'all' }[]
  directMessages: boolean
}

export function createTestChatKind(
  sendReply: (message: OutboundMessage) => Promise<'sent' | 'gone'>,
): SourceKind<TestChatConfig> {
  return {
    kind: 'feishu',
    title: { zh: '测试群聊', en: 'Test Chat' },
    description: { zh: '', en: '' },
    schema: z.object({
      chats: z.array(z.object({ chatId: z.string(), listen: z.enum(['mentions', 'all']) })).default([{ chatId: CHAT, listen: 'all' }]),
      directMessages: z.boolean().default(true),
    }),
    fields: [],
    health: ['feishu'],
    scope: ({ meta }, config) => {
      if (meta.direct) {
        return config.directMessages
          ? { listened: true, observed: false, row: 'direct' }
          : { listened: false, reason: 'direct_messages_not_allowed' }
      }
      const chat = config.chats.find(item => item.chatId === meta.chatId)
      if (!chat) return { listened: false, reason: 'chat_not_allowed' }
      return {
        listened: true,
        observed: chat.listen === 'all',
        row: chat.listen === 'all' ? 'observed' : 'mentions',
        scope: { chatId: chat.chatId },
      }
    },
    repliesTo: trigger => typeof trigger.meta.parentId === 'string' ? key('feishu', trigger.meta.parentId) : undefined,
    channel: {
      allowed: (address, config) => config.chats.some(item => item.chatId === address.chatId) || (config.directMessages && address.chatId === 'oc_dm'),
      send: (_host, message) => sendReply(message),
      link: address => ({
        url: `https://example.test/chat/${address.chatId ?? ''}`,
        label: { zh: '测试消息', en: 'Test message' },
        ...(address.messageId ? { triggerId: key('feishu', address.messageId) } : {}),
      }),
    },
    threadContext: {
      messageId: trigger => String(trigger.meta.messageId ?? trigger.id),
      read: async () => ({ messages: [], body: {} }),
    },
    policy: {
      schema: z.object({
        allowed: z.array(z.object({ id: z.string().min(1), name: z.string().optional() })).default([]),
      }),
      fields: [],
      explicit: { zh: '提及', en: 'Mention' },
    },
  }
}

/** Build a test chat trigger from Alice in `oc_team`, routing relays to `ROUTER_ID`. */
export function feishu(id: string, text: string, overrides: Record<string, unknown> = {}): Trigger {
  const messageId = typeof overrides.message_id === 'string' ? overrides.message_id : `om_${id}`
  const chatId = typeof overrides.chat_id === 'string' ? overrides.chat_id : CHAT
  const chatType = overrides.chat_type === 'p2p' ? 'p2p' : 'group'
  const senderId = typeof overrides.sender_id === 'string' ? overrides.sender_id : MEMBER
  const senderType = typeof overrides.sender_type === 'string' ? overrides.sender_type : 'user'
  const mentions = Array.isArray(overrides.mentions) ? overrides.mentions as { id?: string }[] : [{ id: 'ou_bot' }]
  const mentioned = mentions.some(item => item.id === 'ou_bot' || item.id === 'cli_bot')
  const rootId = 'root_id' in overrides ? (overrides.root_id as string | undefined) : undefined
  const parentId = typeof overrides.parent_id === 'string' ? overrides.parent_id : undefined
  const threadPart = `${chatId}:${rootId || messageId}`
  const epochMs = typeof overrides.create_time === 'string'
    ? Number(overrides.create_time)
    : Date.parse('2026-09-09T00:00:00Z') + Number(id.replace(/\D/g, '') || 0) * 1000
  const at = new Date(epochMs).toISOString()
  return {
    id: key('feishu', messageId),
    source: 'feishu',
    threads: [{ source: 'feishu', id: threadPart }],
    actor: { source: 'feishu', id: senderId },
    human: senderType === 'user',
    ...(chatType === 'p2p' ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}),
    text,
    at,
    channel: { source: 'feishu', thread: `feishu:${threadPart}`, address: { chatId, messageId } },
    meta: {
      sessionId: typeof overrides.sessionId === 'string' ? overrides.sessionId : ROUTER_ID,
      chatId,
      messageId,
      ...(rootId ? { rootId } : {}),
      ...(parentId ? { parentId } : {}),
      direct: chatType === 'p2p',
      mentioned,
    },
  }
}

type RegisteredTool = { name: string; execute: (args: unknown, execution: { signal: AbortSignal }) => Promise<unknown> }
type FakeAgent = {
  id: string; status: string; inbox: { nextTurn: UserMessage[]; nextStep: UserMessage[] }
  cancel: Mock; inject: Mock<(message: UserMessage) => void>; steer: Mock<(message: UserMessage) => void>; followup: Mock<(message: UserMessage) => void>
}
const notice = (id: string, text: string) => ({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'tool-jobs', form: 'notice' } }) as unknown as UserMessage
type HttpHandler = (req: unknown, res: unknown) => Promise<void>
type Delivery = { sessionId: string; mode: 'queue' | 'steer'; id: string; text: string }

/**
 * DSH's job registry as the Executor uses it.
 */
export function jobRegistry(owner: (sessionId: string) => FakeAgent | undefined = () => undefined) {
  type Job = { id: string; owner: string; status: string; label?: string }
  const jobs = new Map<string, Job>()
  const listeners = new Set<{ owner: string; listener: (event: { type: string }) => void }>()
  const waits = new Map<string, ((job: Job) => void)[]>()
  let released = 0
  const emit = (job: Job, type: string) => { for (const listener of [...listeners]) if (listener.owner === job.owner) listener.listener({ type }) }
  const end = (id: string, status = 'completed') => {
    const job = jobs.get(id)!
    job.status = status
    const waiting = waits.get(id) ?? []
    waits.delete(id); released += waiting.length
    for (const wake of waiting) wake({ ...job })
    emit(job, 'settled')
    const agent = waiting.length ? undefined : owner(job.owner)
    const ended = notice(`notice-${id}`, `Job ${id} ended: ${status}`)
    if (agent?.status === 'idle') agent.followup(ended)
    else agent?.inject(ended)
  }
  const service = {
    list: vi.fn((caller: string) => [...jobs.values()].filter(job => job.owner === caller)),
    wait: vi.fn((id: string, _timeoutMs: number, _caller: string, signal?: AbortSignal) => new Promise<Job>((resolve, reject) => {
      const wake = (job: Job) => { signal?.removeEventListener('abort', abort); resolve(job) }
      const abort = () => { waits.set(id, (waits.get(id) ?? []).filter(item => item !== wake)); reject(new Error('wait aborted')) }
      waits.set(id, [...waits.get(id) ?? [], wake])
      signal?.addEventListener('abort', abort, { once: true })
    })),
    kill: vi.fn((id: string) => { queueMicrotask(() => { end(id, 'killed') }); return 'requested' }) as Mock<(id: string) => string>,
    events: { subscribe: (filter: { owner: string }, listener: (event: { type: string }) => void) => {
      const entry = { owner: filter.owner, listener }
      listeners.add(entry)
      return () => { listeners.delete(entry) }
    } },
  }
  return { service, end, output: (id: string) => { emit(jobs.get(id)!, 'output') }, get released() { return released },
    run: (owner: string, label?: string) => { const id = `bash-${jobs.size + 1}`; jobs.set(id, { id, owner, status: 'running', label }); return id } }
}

/**
 * DSH's subagents as the Executor uses them.
 */
export function subagentRuntime(agents: Map<string, FakeAgent>) {
  const children = new Map<string, { parent: string; live: boolean; settled: PromiseWithResolvers<void> }>()
  const closed = new Set<string>()
  const settle = (id: string, wake = true) => {
    const child = children.get(id)
    if (!child?.live) return
    child.live = false
    agents.delete(id)
    const parent = agents.get(child.parent), ended = notice(`settled-${id}`, `Subagent ${id} settled`)
    if (!wake) parent?.inject(ended)
    else if (parent?.status === 'idle') parent.followup(ended)
    else parent?.steer(ended)
    child.settled.resolve()
  }
  const service = {
    waitForChildren: vi.fn(async (parent: { id: string }) => {
      const live = [...children.values()].filter(child => child.parent === parent.id && child.live)
      await Promise.all(live.map(child => child.settled.promise))
      return live.length > 0
    }),
    listChildren: vi.fn(async (id: string) => [...children].filter(([, child]) => child.parent === id).map(([childId]) => ({ id: childId }))),
    drainChildren: vi.fn(async (_parent: { id: string }, ids: readonly string[]) => { for (const id of ids) settle(id) }),
    drainDescendants: vi.fn(async (parents: readonly { id: string }[]) => {
      for (const parent of parents) {
        closed.add(parent.id)
        for (const [id, child] of children) if (child.parent === parent.id) settle(id, false)
      }
    }),
    interrupt: vi.fn((id: string) => { settle(id) }),
  }
  const spawn = (parent: string) => {
    if (closed.has(parent)) throw new Error('DRAINING: the Session admits no new subagents')
    const id = `child-${children.size + 1}`
    children.set(id, { parent, live: true, settled: Promise.withResolvers<void>() })
    agents.set(id, { id, status: 'running', session: { header: { parentSession: parent } } } as never)
    return id
  }
  return { service, settle, spawn, live: (id: string) => !!children.get(id)?.live }
}

/** @param seed - writes to the database before the Runtime opens it. */
export async function startRuntime(seed?: (store: Store) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'orchestrator-host-'))
  vi.spyOn(Commands.prototype, 'git').mockResolvedValue('')
  vi.spyOn(Commands.prototype, 'run').mockResolvedValue('{"ok":true,"data":{}}')
  const sendReply = vi.fn<(message: OutboundMessage) => Promise<'sent' | 'gone'>>(async () => 'sent')
  const scoped = 'git config -z --show-scope --get-regexp ^(credential\\..*|http\\..*extraheader)$'
  const answers: Record<string, string> = {
    ['git config -z --show-origin --get user.useConfigOnly']: `file:${workerGitConfig(directory)}\0true\0`,
    [scoped]: 'global\0credential.helper\n\0',
  }
  const hooks: { prepare?: Promise<void> } = {}
  const subprocess = { spawn: vi.fn((spec: { argv: readonly string[] }) => {
    const argv = [...spec.argv]
    if (argv[0] === 'cmd.exe' && argv[1] === '/d' && argv[2] === '/c') argv.splice(0, 3)
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
    const exited = { exitCode: 0, signal: null }
    const isPrepare = argv[0] === 'sh' || argv[0] === 'pwsh' || argv[0] === 'powershell.exe'
    const done = isPrepare && hooks.prepare ? hooks.prepare.then(() => exited) : Promise.resolve(exited)
    return { done, collected: { stdout: reader(answers[argv.join(' ')] ?? ''), stderr: reader('') } }
  }) }
  const agents = new Map<string, FakeAgent>()
  const steps = new Map<string, () => void>(), claims = new Map<string, () => void>()
  const tools = new Map<string, Map<string, RegisteredTool>>()
  const deliveries = vi.fn<(request: Delivery) => void>()
  let http!: HttpHandler
  const resolveDefault = async (id: string) => agents.has(id) ? { agent: agents.get(id) } : { error: { code: 'session/not-found' } }
  const controller = {
    create: vi.fn(async ({ sessionId, agentPreset }: { sessionId: string; agentPreset?: string }) => {
      if (agents.has(sessionId)) return
      const agentCtx = new Context()
      const sessionTools = new Map<string, RegisteredTool>()
      tools.set(sessionId, sessionTools)
      const register = (tool: RegisteredTool) => { sessionTools.set(tool.name, tool); return () => sessionTools.delete(tool.name) }
      agentCtx.reflect.provide('tools', { register, get: () => undefined, restrict: vi.fn(() => () => {}), guard: vi.fn(() => () => {}) })
      agentCtx.reflect.provide('skills', { register: () => () => {} })
      agentCtx.reflect.provide('systemPrompt', { section: () => () => {} })
      const inbox = { nextTurn: [] as UserMessage[], nextStep: [] as UserMessage[],
        remove: (id: string) => [inbox.nextTurn, inbox.nextStep].some(list => {
          const at = list.findIndex(message => message.id === id)
          if (at >= 0) list.splice(at, 1)
          return at >= 0
        }) }
      const taken = new Set<string>()
      let turn = 0
      const take = (starts: boolean, cut = false) => {
        const agent = agents.get(sessionId)!
        const queued = starts ? inbox.nextTurn.filter(message => !taken.has(message.id)).slice(0, 1) : []
        for (const message of [...inbox.nextStep.filter(item => !taken.has(item.id)), ...queued]) {
          taken.add(message.id)
          ctx.emit('agent/inbox/claimed', { agent, message, turn } as never)
          if (!cut) ctx.emit('session/event', session as never, { type: 'user/message', data: message } as never)
        }
      }
      steps.set(sessionId, () => { take(false) })
      claims.set(sessionId, () => { take(false, true) })
      const deliver = (mode: 'queue' | 'steer') => vi.fn((message: UserMessage) => {
        inbox[mode === 'queue' ? 'nextTurn' : 'nextStep'].push(message)
        deliveries({ sessionId, mode, id: message.id, text: message.content.map(block => block.type === 'text' ? block.text : '').join('') })
        const agent = agents.get(sessionId)!
        if (agent.status !== 'idle') return
        agent.status = 'running'
        ctx.emit('agent/status', { agent, status: 'running' } as never)
        turn++
        take(true)
      })
      const session = { id: sessionId, header: { agentPreset }, snapshotEvents: () => [], requestHeader: () => undefined, append: vi.fn() }
      const model = { current: () => undefined, select: vi.fn((selection: unknown) => { session.append('model/selection', selection) }) }
      let status = 'idle'
      const idle: (() => void)[] = []
      const cancel = vi.fn((_cause: unknown, options?: { keepInbox?: boolean }) => {
        if (!options?.keepInbox) { inbox.nextTurn.length = 0; inbox.nextStep.length = 0 }
        if (status === 'idle') return
        queueMicrotask(() => {
          const agent = agents.get(sessionId)!
          if (agent.status === 'idle') return
          agent.status = 'idle'
          ctx.emit('agent/status', { agent, status: 'idle' } as never)
        })
      })
      agents.set(sessionId, { id: sessionId, ctx: agentCtx, inbox, model, followup: deliver('queue'), steer: deliver('steer'), inject: vi.fn(), session, cancel,
        get status() { return status }, set status(next: string) { status = next; if (next === 'idle') for (const wake of idle.splice(0)) wake() },
        whenIdle: () => status === 'idle' ? Promise.resolve() : new Promise<void>(resolve => { idle.push(resolve) }) } as never)
      ctx.emit('agent/created', { agent: agents.get(sessionId), source: 'startup' } as never)
    }),
    selectModel: vi.fn(async () => {}), resolveAgent: vi.fn(resolveDefault), rename: vi.fn(async () => {}),
    prompt: vi.fn(() => { throw new Error('Plugin delivery must not use user RPC') }),
  }
  const reader = { read: async () => ({ events: [] }), [Symbol.asyncDispose]: async () => {} }
  const persistence = { flush: vi.fn(async () => {}), open: vi.fn(async () => reader) }
  const webServer = { host: '127.0.0.1', port: 3082, register: (route: { handler: HttpHandler }) => { http = route.handler; return () => {} } }
  const jobs = jobRegistry(id => agents.get(id))
  const subagents = subagentRuntime(agents)
  const services = { agents: { get: (id: string) => agents.get(id), list: () => [...agents.values()] },
    llm: { resolveCallConfig: vi.fn(async (value: unknown) => value) }, sessionController: controller,
    sessionPersistence: persistence, workspaceRegistry: { create: async (cwd: string) => ({ id: cwd }) }, permissionPresets: { set: () => {} }, subprocess, webServer,
    jobs: jobs.service, subagents: subagents.service }
  const ctx = new Context()
  for (const [name, service] of Object.entries(services)) ctx.reflect.provide(name, service)
  if (seed) {
    const seeded = new Store(join(directory, 'orchestrator.sqlite'))
    seed(seeded)
    seeded.close()
  }
  const runtime = new Runtime(ctx, testMachine({ stateDir: directory }), vi.fn())
  await runtime.ready
  runtime.sources.register(createTestChatKind(sendReply))
  const settings = runtime.store.settings()
  runtime.store.saveSettings({
    ...settings,
    eval: { ...settings.eval, mode: 'auto' },
    policy: { ...settings.policy, sources: { ...settings.policy.sources, feishu: { allowed: [{ id: MEMBER, name: 'Alice' }] } } },
    sources: { ...settings.sources, feishu: { enabled: true, config: { chats: [{ chatId: CHAT, listen: 'all' }], directMessages: true } } },
  })
  await controller.create({ sessionId: ROUTER_ID, agentPreset: ROUTER_PRESET })
  deliveries.mockClear()

  const setPaused = async (paused: boolean) => {
    runtime.store.saveSettings({ ...runtime.store.settings(), paused })
    runtime.effects.kick()
    if (!paused) await runtime.pump()
  }

  /** Parsed JSON payloads delivered to `sessionId`. */
  const relays = (sessionId: string) => deliveries.mock.calls.map(([call]) => call).filter(call => call.sessionId === sessionId)
    .map(call => JSON.parse(call.text) as Record<string, unknown>)
  const candidates = () => relays(ROUTER_ID).filter(item => item.kind === 'candidate').map(item => item.trigger_id)
  const runTool = async (sessionId: string, name: string, args: unknown) => {
    const tool = tools.get(sessionId)?.get(name)
    if (!tool) throw new Error(`Tool ${name} is not registered for ${sessionId}`)
    return await tool.execute(args, { signal: new AbortController().signal }) as Record<string, unknown>
  }
  async function route(item: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { results } = await runTool(ROUTER_ID, 'orchestrator_route', { decisions: [item] }) as { results: Record<string, unknown>[] }
    if (results[0]!.refused) throw new Error(String(results[0]!.refused))
    return results[0]!
  }
  async function acceptedTicket(trigger: Trigger) {
    runtime.receive(trigger)
    await runtime.idle()
    const result = await route({ kind: 'accept', trigger_id: trigger.id, title: `Fix ${trigger.id}`, worktree_name: 'fix-regression', acknowledgement: '收到，修复回归。' })
    await runtime.idle()
    const ticket = runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
    return { trigger, ticket, sessionId: `worker-${ticket.id}` }
  }
  async function api(method: string, path: string, json?: unknown) {
    let status = 0, text = ''
    const chunks = json === undefined ? [] : [Buffer.from(JSON.stringify(json))]
    const req = { method, url: `/orchestrator/api/${path}`, headers: { host: '127.0.0.1:3082', 'x-orchestrator-request': '1' }, async *[Symbol.asyncIterator]() { yield* chunks } }
    await http(req, { writeHead: (code: number) => { status = code }, end: (data: string) => { text = data } })
    return { status, body: JSON.parse(text) as Record<string, unknown> }
  }
  async function stop() { await runtime.stop(); vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) }
  const step = (sessionId: string) => { steps.get(sessionId)!() }
  const claim = (sessionId: string) => { claims.get(sessionId)!() }
  return {
    runtime, routerId: ROUTER_ID, setPaused, sendReply, ctx, directory, agents, tools, deliveries, relays, candidates, runTool, route,
    acceptedTicket, api, controller, subprocess, hooks, resolveDefault, stop, jobs, subagents, step, claim,
  }
}
export type Host = Awaited<ReturnType<typeof startRuntime>>
