/** Lifecycle, prompt/tool decoration, message delivery, and budget retry tracking for Router and Worker DSH sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { key, liveTicket, type Ticket } from '../core/index.ts'
import { mandateInstructions, ticketOfSession } from '../executor/dsh.ts'
import type { HealthEntry } from '../infra/health.ts'
import { currentPreset, ROUTER_PRESET, routerToolSession } from '../sources/dsh.ts'
import { AgentDelivery, messageId } from './delivery.ts'
import { Later, type Effects, type EffectPayloads } from './effects.ts'
import type { Variable } from './execution-environment.ts'
import { reportRef } from './notices.ts'
import { RetryHealth } from './retry-health.ts'
import { initializeRoleModel } from './role-models.ts'
import type { PromptVersion, Prompts } from './prompts.ts'
import type { Store } from './store.ts'
import { KV } from '../kv.ts'
import type { RegisterTool, Tool } from './tools/tool.ts'
import { MEMORY_GUIDE, type SessionMemory } from './session-memory.ts'
import { installWorkerSandbox } from './worker-sandbox.ts'

export { ROUTER_PRESET }
/** The agent preset Executor Sessions are created with, defined in `cordis.patch.yml`. */
export const WORKER_PRESET = 'dsh-superagent-worker'

/** Host dependencies used by `Sessions`. */
export interface SessionsHost {
  readonly memory?: SessionMemory
  readonly context: Context
  readonly store: Pick<Store, 'tickets' | 'settings' | 'get' | 'set' | 'delete' | 'keys'>
  readonly prompts: Pick<Prompts, 'current' | 'version' | 'compose'>
  readonly effects: Pick<Effects, 'enqueue' | 'handle' | 'idle' | 'pending' | 'sequence'>
  readonly health: HealthEntry
  readonly lifetime: AbortSignal
  closing(): boolean
  environment(ticket: Ticket): Variable[]
  tools(agent: Agent, ticket?: Ticket): Tool[]
}

interface SessionBinding { disposers: (() => void)[]; role: 'orchestrator' | 'worker'; subagent?: true }

function queuedDestination(sessionId: unknown): string {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('Queued Router message has no destination. Check the previous database’s master-id.')
  return sessionId
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent-preset/selected'(sessionId: string, agentPreset: string): void
  }
}

const WORK_TOOLS = ['read', 'write', 'edit', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'job_output', 'job_list', 'job_kill', 'web_search',
  'web_fetch', 'skill', 'todo_write', 'subagent', 'list_subagent_models', 'send_message', 'list_agents', 'interrupt_agent']
const MAIN_TOOLS = ['skill', 'bash', 'pwsh', 'read', 'read_image', 'job_output', 'job_list', 'job_kill']
const NO_WAIT = 'Reports, follow_up notices, new candidates and a background job\'s end with its output arrive by themselves as messages; '
  + 'end the turn instead of waiting for them.'
const DEFAULT_WAIT = 'This shell waits up to 60 seconds by default: pass timeoutMs of at most 30000, or run_in_background, '
  + 'as a waiting step holds back new candidates.'
const SLEEP = /(?:^|[;&|({!`\n]|\b(?:do|then|else|elif|if|while|until|time|exec|nohup|command|env)\s)\s*(?:(?:\S*\/)?sleep|Start-Sleep)\b/i

function noWait({ name, arguments: input }: { name: string; arguments: unknown }, routed: () => boolean): string | undefined {
  const args = (input ?? {}) as { command?: unknown; timeoutMs?: unknown; run_in_background?: unknown; wait?: unknown; timeout_ms?: unknown }
  if (name === 'bash' || name === 'pwsh') {
    const sleeps = typeof args.command === 'string' && SLEEP.test(args.command)
    if (sleeps || typeof args.timeoutMs === 'number' && args.timeoutMs > 30_000) return NO_WAIT
    if (args.timeoutMs === undefined && args.run_in_background !== true && !routed()) return DEFAULT_WAIT
  }
  if (name === 'job_output' && args.wait === true && (typeof args.timeout_ms === 'number' ? args.timeout_ms > 5_000 : !routed())) return NO_WAIT
  return undefined
}

/**
 * Decorates `Superagent Router` conversations and `worker-*` Executor sessions synchronously with role system prompts and restricted tool sets,
 * and delivers deduplicated relays and notices to the originating Router Session.
 */
export class Sessions {
  private readonly agentDelivery: AgentDelivery
  private readonly bindings = new Map<Agent, SessionBinding>()
  private readonly retryHealth = new RetryHealth()
  private readonly ctx: Context
  constructor(private readonly host: SessionsHost) {
    this.ctx = host.context
    this.agentDelivery = new AgentDelivery(host.context)
    host.effects.handle('relay', async (payload, requestId) => {
      const { sessionId, text, legacyDestination } = payload
      await this.sendToRouter(queuedDestination(sessionId), key(requestId), text, 'steer', legacyDestination, { requestId, payload })
    }, { ordered: 'session' })
    host.effects.handle('notice', ({ sessionId, value, summary, legacyDestination }, name) => {
      const text = JSON.stringify(value)
      return this.sendToRouter(queuedDestination(sessionId), `notice:${name}:${key(text)}`, text, { inject: summary }, legacyDestination).then(() => {})
    }, { ordered: 'session' })
  }
  /** Subscribes to host agent and preset events so Router and Worker sessions are decorated synchronously before their first step. */
  private disposeSandbox?: () => void

  install(): void {
    const ctx = this.ctx
    this.disposeSandbox = installWorkerSandbox(ctx, agent => this.workerTicket(agent))
    ctx.on('agent/pre-step', async (packet, next) => {
      const result = await next()
      const binding = this.bindings.get(packet.agent)
      if (result.kind === 'enter' && binding && !binding.subagent) {
        for (const message of result.messages) this.host.memory?.capture(packet.agent, message, this.ticketOf(packet.agent))
      }
      return result
    })
    for (const marker of this.host.store.keys(KV.sessions.queuedRelay)) {
      const relay = this.host.store.get(marker)
      if (relay && !this.host.effects.pending('relay', relay.requestId)) {
        this.host.effects.enqueue('relay', relay.requestId, relay.payload, { sequence: relay.sequence })
      }
    }
    ctx.on('agent/disposed', ({ agent }) => {
      this.release(agent)
      this.retryHealth.clear(agent.id); this.updateModelHealth()
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'user/message' && event.data.source.kind === 'dsh-superagent') {
        const marker = KV.sessions.queuedRelay(event.data.id)
        if (this.host.store.get(marker)?.payload.sessionId === session.id) {
          void Promise.resolve().then(() => ctx.sessionPersistence.flush()).then(() => {
            if (!this.host.closing()) this.host.store.delete(marker)
          }).catch(error => ctx.logger.warn('Router inbox checkpoint failed: %s', String(error)))
        }
      }
      const data = event.data as { agentPreset?: string } | undefined
      if ((event.type as string) === 'agent-preset/selected') {
        const live = ctx.agents.get(session.id)
        if (live) this.syncPreset(live, data?.agentPreset)
      }
      const agent = ctx.agents.get(session.id)
      const binding = agent && agent.session === session ? this.bindings.get(agent) : undefined
      if (!agent || !binding || binding.subagent) return
      this.retryHealth.observe(agent.id, event)
      this.updateModelHealth()
    })
    ctx.on('agent/created', ({ agent }) => { this.decorate(agent); return undefined })
    ctx.inject(['agentPresets'], child => {
      child.on('agent-preset/selected', (sessionId, preset) => {
        const ticketId = ticketOfSession(sessionId), agent = ctx.agents.get(sessionId as SessionId)
        if (!agent) return
        if (ticketId && this.host.store.tickets.get(ticketId)) {
          if (preset !== WORKER_PRESET) {
            const presets = child.get('agentPresets') as { select(target: Agent, next: string): Promise<string> }
            presets.select(agent, WORKER_PRESET).catch(() => {})
          }
          return
        }
        this.syncPreset(agent, preset)
      })
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && !this.host.closing()) { this.retryHealth.clear(agent.id); this.updateModelHealth() }
    })
    for (const agent of ctx.agents?.list?.() ?? []) this.decorate(agent)
  }
  private syncPreset(agent: Agent, preset = currentPreset(this.ctx, agent.session)): void {
    if (ticketOfSession(agent.id) !== undefined) return
    if (preset === ROUTER_PRESET) {
      this.decorate(agent, 'orchestrator')
      this.host.store.set(KV.sessions.routerAvailability(agent.id), 'active')
    } else if (this.bindings.get(agent)?.role === 'orchestrator') {
      this.release(agent)
      this.host.store.set(KV.sessions.routerAvailability(agent.id), 'switched')
    }
  }
  /** Resolves or creates a managed session and applies the worker permission preset only to workers. */
  async ensure(id: string, cwd: string, title: string, role: 'orchestrator' | 'worker'): Promise<Agent> {
    const ctx = this.ctx
    let result = await ctx.sessionController.resolveAgent(id as SessionId)
    if ('error' in result && result.error.code === 'session/not-found') {
      const workspace = await ctx.workspaceRegistry.create(cwd)
      await ctx.sessionController.create({ sessionId: id as SessionId, workspaceId: workspace.id,
        agentPreset: role === 'worker' ? WORKER_PRESET : ROUTER_PRESET })
      result = await ctx.sessionController.resolveAgent(id as SessionId)
    }
    if ('error' in result) throw result.error
    if (role === 'orchestrator' && !this.routed(result.agent)) throw new Later('The session has not selected Superagent Router')
    const settings = this.host.store.settings()
    await initializeRoleModel(ctx, result.agent, role === 'orchestrator' ? settings.eval.model : settings.executor.model)
    this.decorate(result.agent, role)
    if (role === 'worker') ctx.permissionPresets.set(result.agent.session, 'danger-full-access')
    await ctx.sessionController.rename({ sessionId: id as SessionId, title })
    return result.agent
  }
  async holds(sessionId: string, requestId: string): Promise<boolean> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    return !('error' in result) && await this.agentDelivery.holds(result.agent, key(requestId))
  }
  /** Deliver a message once per request id to `sessionId`; throws if `sessionId` cannot be resolved. */
  async prompt(sessionId: string, requestId: string, text: string, mode: 'queue' | 'steer' | { inject: string }, authorize?: () => void,
    accepted?: () => void): Promise<void> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    if ('error' in result) throw result.error
    await this.agentDelivery.send(result.agent, key(requestId), text, mode, this.host.lifetime, authorize, accepted)
  }
  /** Deliver a relay or candidate to a Router Session if it still exists and is not archived; silently skips deleted/archived chats. */
  async deliverIfPresent(sessionId: string | undefined, requestId: string, text: string, mode: 'queue' | 'steer'): Promise<boolean> {
    if (!sessionId) return false
    return this.sendToRouter(sessionId, key(requestId), text, mode)
  }
  private relayCurrent(requestId: string, { sessionId, report }: EffectPayloads['relay']): boolean {
    if (report) {
      const ticket = this.host.store.tickets.get(report.ticketId)
      if (!ticket || ticket.ended?.outcome === 'stopped' || reportRef(ticket)?.version !== report.version) return false
    }
    const prefix = sessionId + ':attention:'
    if (!requestId.startsWith(prefix)) return true
    const [ticketId, attentionId] = requestId.slice(prefix.length).split(':')
    const ticket = ticketId && this.host.store.tickets.get(ticketId)
    return !!ticket && !ticket.ended && !!attentionId && ticket.attention?.id === attentionId
  }

  /** A host step can decline or remove a claimed message before it enters Session history. */
  retryClaimed(agent: Agent, messages: readonly UserMessage[]): void {
    for (const message of messages) {
      if (message.source.kind !== 'dsh-superagent') continue
      const marker = KV.sessions.queuedRelay(message.id)
      const relay = this.host.store.get(marker)
      if (relay?.payload.sessionId !== agent.id) continue
      if (this.relayCurrent(relay.requestId, relay.payload)) {
        this.host.effects.enqueue('relay', relay.requestId, relay.payload, { sequence: relay.sequence, delayMs: 2000 })
      }
      else this.host.store.delete(marker)
    }
  }
  /** Recheck a claimed relay before the host exposes it to the model. */
  admitRelay(agent: Agent, message: UserMessage): boolean {
    if (message.source.kind !== 'dsh-superagent' || ticketOfSession(agent.id) !== undefined) return true
    const marker = KV.sessions.queuedRelay(message.id)
    const relay = this.host.store.get(marker)
    const archived = this.ctx.workspaceRegistry?.archivedSessionIds?.includes(agent.id)
    if (!relay) return !archived && this.routed(agent)
    if (relay.payload.sessionId !== agent.id) return false
    if (archived || !this.relayCurrent(relay.requestId, relay.payload)) {
      this.host.store.delete(marker)
      return false
    }
    if (this.routed(agent)) return true
    this.host.effects.enqueue('relay', relay.requestId, relay.payload, { sequence: relay.sequence })
    return false
  }
  private async sendToRouter(sessionId: string, deliveryId: string, text: string, mode: 'queue' | 'steer' | { inject: string },
    legacyDestination = false, relay?: { requestId: string; payload: EffectPayloads['relay'] }): Promise<boolean> {
    const availability = KV.sessions.routerAvailability(sessionId)
    if (this.ctx.workspaceRegistry?.archivedSessionIds?.includes(sessionId as SessionId)) {
      this.host.store.set(availability, 'archived')
      if (relay && !legacyDestination) this.host.store.delete(KV.sessions.queuedRelay(messageId(deliveryId)))
      if (legacyDestination) throw new Error(`Previous Router session ${sessionId} is archived`)
      return false
    }
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    if ('error' in result) {
      if (result.error.code === 'session/not-found') {
        this.host.store.set(availability, 'missing')
        if (relay && !legacyDestination) this.host.store.delete(KV.sessions.queuedRelay(messageId(deliveryId)))
        if (legacyDestination) throw new Error(`Previous Router session ${sessionId} is missing`)
        return false
      }
      throw result.error
    }
    const marker = KV.sessions.queuedRelay(messageId(deliveryId))
    const current = () => !relay || this.relayCurrent(relay.requestId, relay.payload)
    if (!current()) {
      // An old inbox copy still needs its marker until pre-step discards it.
      if (result.agent.status === 'idle' && ![...result.agent.inbox.nextTurn, ...result.agent.inbox.nextStep].some(item => item.id === messageId(deliveryId))) {
        this.host.store.delete(marker)
      }
      return false
    }
    const authorize = () => {
      if (this.ctx.workspaceRegistry?.archivedSessionIds?.includes(result.agent.id)) throw new Later('Router archived during delivery')
      if (!this.routed(result.agent)) {
        this.host.store.set(availability, 'switched')
        throw new Later('Waiting for the originating session to select Superagent Router')
      }
      if (!current()) throw new Later('The question changed during delivery')
    }
    authorize()
    if (relay) this.host.store.set(marker, { ...relay, sequence: this.host.effects.sequence('relay', relay.requestId) })
    const recorded = await this.agentDelivery.send(result.agent, deliveryId, text, mode, this.host.lifetime, authorize)
    if (relay && recorded) this.host.store.delete(marker)
    if (this.routed(result.agent)) this.host.store.set(availability, 'active')
    return true
  }
  promptedId(requestId: string): MessageId { return messageId(key(requestId)) }
  /** Enqueues a steering relay to the originating Router Session `sessionId`. */
  relay(sessionId: string | undefined, requestId: string, text: string, report?: ReturnType<typeof reportRef>): void {
    if (!sessionId) return
    this.host.effects.enqueue('relay', `${sessionId}:${requestId}`, { sessionId, text, ...(report ? { report } : {}) })
  }
  /** Enqueues a durable background notice for injection into Router Session `sessionId`. */
  notify(sessionId: string | undefined, name: string, value: Record<string, unknown>, summary: string): void {
    if (!sessionId) return
    this.host.effects.enqueue('notice', `${sessionId}:${name}`, { sessionId, value, summary })
  }
  promptVersion(sessionId: string): PromptVersion {
    const revision = this.host.store.get(KV.sessions.prompts(sessionId))?.at(-1)
    return revision === undefined ? this.host.prompts.current() : this.host.prompts.version(revision)
  }
  mayRead(sessionId: string, revision: number): boolean {
    return revision === this.promptVersion(sessionId).revision || (this.host.store.get(KV.sessions.prompts(sessionId)) ?? []).includes(revision)
  }
  private registerTool(agent: Agent, binding: SessionBinding): RegisterTool {
    return (name, description, schema, execute) => {
      binding.disposers.push(agent.ctx.tools.register({ name, description, parameters: z.toJSONSchema(schema),
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => {
          const text = { type: 'text' as const, text: JSON.stringify(value) }
          const image = value && typeof value === 'object' && 'image' in value ? (value as { image: never }).image : undefined
          return image ? [text, { type: 'image' as const, attachment: image }] : [text]
        } },
        execute: (args, execution) => {
          if (binding.role !== 'orchestrator') return execute(schema.parse(args), execution.signal)
          if (this.bindings.get(agent) !== binding || !this.routed(agent)) throw new Error('The originating session is no longer a Superagent Router')
          return routerToolSession.run(agent.id, () => execute(schema.parse(args), execution.signal, () => execution.concludeTurn()))
        } }))
    }
  }
  modelRetry(sessionId: string | undefined) {
    const retry = sessionId ? this.retryHealth.get(sessionId) : undefined
    return retry ? { model_retry: retry } : {}
  }
  private updateModelHealth(): void {
    const retries = this.retryHealth.list()
    this.host.health.set(retries.length
      ? { state: 'error', detail: retries.slice(0, 5).map(item => `${item.sessionId}: ${item.provider} is over its model budget; retried ${item.attempts} times, waiting since ${item.since}; the model and retry policy are unchanged`).join('; ') + (retries.length > 5 ? `; ${retries.length - 5} more Sessions` : ''), at: retries.at(-1)!.lastAt }
      : { state: 'ready', detail: 'No managed Session is waiting on a model budget retry' })
  }
  private ticketOf(agent: Agent): Ticket | undefined {
    const ticketId = ticketOfSession(agent.id)
    return ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
  }
  /** Synchronously decorates `agent` if it is a Router Session (`ROUTER_PRESET`) or a Ticket's Worker Session. */
  decorate(agent: Agent, forcedRole?: 'orchestrator' | 'worker'): void {
    if (this.bindings.has(agent)) return
    const host = this.host
    const ticket = forcedRole === 'orchestrator' ? undefined : this.ticketOf(agent)
    const master = !ticket && (forcedRole === 'orchestrator' || this.routed(agent))
    if (!master && !ticket) { this.limitSubagent(agent); return }
    const role = master ? 'orchestrator' : 'worker'
    const binding: SessionBinding = { disposers: [], role }
    this.bindings.set(agent, binding)
    this.retryHealth.restore(agent.id, agent.session.snapshotEvents())
    if (agent.status === 'idle') this.retryHealth.clear(agent.id)
    this.updateModelHealth()
    binding.disposers.push(agent.ctx.systemPrompt.section({ name: 'dsh-superagent-policy', order: 9999, interpolate: false, text: context => {
      const version = this.promptFor(agent, context?.signal !== undefined)
      const current = ticket && host.store.tickets.get(ticket.id)
      const composed = host.prompts.compose(version.config, role, current ? host.environment(current) : undefined)
      return `[dsh-superagent prompt revision ${version.revision}]\n${composed}\n${current ? mandateInstructions(current.mandate) : ''}\n${host.memory ? MEMORY_GUIDE : ''}`
    }, ...(master ? { complete: true } : {}) }))
    const register = this.registerTool(agent, binding)
    if (host.memory) {
      const memory = host.memory
      const item = memory.tool(agent, ticket)
      register(item.name, item.description, item.schema, item.execute)
      if (agent.ctx.systemPrompt.context) binding.disposers.push(agent.ctx.systemPrompt.context({
        name: 'superagent-collaboration-memory', order: 9998, interpolate: false,
        text: () => memory.context(agent, this.ticketOf(agent)),
      }))
    }
    for (const tool of host.tools(agent, ticket)) register(tool.name, tool.description, tool.schema, tool.execute)
    if (master) {
      const parent = scopeParentOf(agent)
      const allow = MAIN_TOOLS.filter(name => agent.ctx.tools.get(name, parent))
      binding.disposers.push(agent.ctx.tools.restrict({ allow }),
        agent.ctx.tools.guard(execution => noWait(execution, () => this.routed(agent))))
    } else {
      binding.disposers.push(...this.workOnly(agent, ticket!.id))
    }
  }
  private routed(agent: Agent): boolean {
    return ticketOfSession(agent.id) === undefined && currentPreset(this.ctx, agent.session) === ROUTER_PRESET
  }
  private workOnly(agent: Agent, ticketId: string): (() => void)[] {
    const store = this.host.store
    const parent = scopeParentOf(agent)
    const allow = WORK_TOOLS.filter(name => agent.ctx.tools.get(name, parent))
    return [agent.ctx.tools.restrict({ allow }), agent.ctx.tools.guard(() => {
      const current = store.tickets.get(ticketId)
      return !current || !liveTicket(current) ? 'Ticket ended; new work needs a new authorized ticket' : undefined
    })]
  }
  private limitSubagent(agent: Agent): void {
    const ticket = this.workerTicket(agent)
    if (!ticket) return
    this.bindings.set(agent, { disposers: this.workOnly(agent, ticket.id), role: 'worker', subagent: true })
  }
  private workerTicket(agent: Agent): Ticket | undefined {
    const own = this.ticketOf(agent)
    if (own) return own
    let parent = agent.session?.header?.parentSession
    for (let depth = 0; parent !== undefined && ticketOfSession(parent) === undefined && depth < 8; depth++) {
      parent = this.ctx.agents.get(parent)?.session?.header?.parentSession
    }
    const ticketId = parent === undefined ? undefined : ticketOfSession(parent)
    return ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
  }
  private promptFor(agent: Agent, bind: boolean): PromptVersion {
    const version = this.host.prompts.current()
    if (!bind) return version
    const { store } = this.host
    const revisions = store.get(KV.sessions.prompts(agent.id)) ?? []
    const bound = [...revisions.filter(revision => revision !== version.revision), version.revision]
    if (revisions.at(-1) !== version.revision) store.set(KV.sessions.prompts(agent.id), bound)
    return version
  }
  private release(agent: Agent): void {
    const binding = this.bindings.get(agent)
    if (!binding) return
    this.bindings.delete(agent)
    for (const dispose of binding.disposers.splice(0).reverse()) {
      try { dispose() } catch (error) { this.ctx.logger.warn('dsh-superagent could not release what it registered for a Session: %s', String(error)) }
    }
  }
  /** Active decorated Router agents currently loaded in memory. */
  routerAgents(): Agent[] {
    return [...this.bindings.entries()].flatMap(([agent, binding]) => binding.role === 'orchestrator' ? [agent] : [])
  }
  dispose(): void {
    this.disposeSandbox?.()
    for (const agent of [...this.bindings.keys()]) this.release(agent)
  }
}
