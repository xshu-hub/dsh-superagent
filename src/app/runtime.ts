/** Application composition root and lifecycle manager for dsh-superagent. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subprocess'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { Engine, type DomainEvent, type ReceiveResult, type Ticket, type Trigger } from '../core/index.ts'
import { settingsPolicy } from '../policy.ts'
import { SourceRegistry } from '../sources/registry.ts'
import { Commands } from '../infra/commands.ts'
import type { Deployment, Machine } from '../deployment.ts'
import { environmentOf, ticketEnvironment, type Variable } from './execution-environment.ts'
import type { SetupProblem } from '../setup.ts'
import { DshExecutor, sourceTrigger, workerSessionId } from '../executor/dsh.ts'
import { MasterAssessor } from './assessment.ts'
import { Store } from './store.ts'
import { evalsHealth } from './views/tickets.ts'
import { TextCache } from './cache.ts'
import { Later, Effects } from './effects.ts'
import { Prompts } from './prompts.ts'
import { registerHttp, type HttpHost } from './http.ts'
import type { LinkTarget } from './views/records.ts'
import { candidateCard, repliedTo, sourceLink, type LinkHost } from './links.ts'
import { eventNotice, followupNotice } from './notices.ts'
import { HealthBoard } from '../infra/health.ts'
import { Outbox } from './outbox.ts'
import { Passes } from './passes.ts'
import { Setup } from './setup.ts'
import { createDshKind, dshThreadKey, installDshRouterIntake, routerReceipt, routerSessionOfThread, routerSessionOfTicket, routerSessionOfTrigger, SOURCE } from '../sources/dsh.ts'
import { health, sourceContext, type Health, type SourceContext, type SourceHost } from '../sources/host.ts'
import { Sessions } from './sessions.ts'
import { sourceContextOf, type SourceContextDeps } from './source-context.ts'
import type { ResourceHost } from './resources.ts'
import { mainTools, type MainToolsHost } from './tools/main.ts'
import { executorTools, type ExecutorToolsHost } from './tools/executor.ts'
import { SessionMemory } from './session-memory.ts'
import { MemoryPanelStore } from './memory-panel.ts'

declare module '@deepseek-ai/cordis' { interface Context { orchestrator: SourceHost } }
const now = (): string => new Date().toISOString()

function targetSessionForEvent(store: Store, event: DomainEvent): string | undefined {
  if (event.type === 'ticket.ended') return routerSessionOfTicket(store, store.tickets.get(event.data.ticketId))
  if (event.type === 'trigger.requeued') return routerSessionOfTrigger(store, event.data.triggerId)
  if (event.type === 'thread.unsubscribed') {
    return routerSessionOfThread(event.data.threadKey)
      ?? (event.data.by === 'executor' ? routerSessionOfTicket(store, store.tickets.get(event.data.ticketId)) : undefined)
      ?? routerSessionOfTrigger(store, store.read.firstTrigger(event.data.threadKey)?.id)
  }
  return undefined
}

export const STATE_LOCK_STALE_MS = 30_000

/**
 * Composition root of dsh-superagent that connects `Store`, `Setup`, `Engine`, `SourceRegistry`, `Effects`, `Outbox`, `Passes`, `Sessions`, `Prompts`, `DshExecutor`, and `MasterAssessor`.
 * Registers the built-in DSH Router intake hook and read-only Kanban HTTP routes, locking the state directory before opening SQLite.
 */
export class Runtime extends Service implements SourceHost {
  readonly store: Store
  readonly setup: Setup
  readonly prompts: Prompts
  readonly effects: Effects
  readonly sources: SourceRegistry
  readonly commands: Commands
  readonly sessions: Sessions
  readonly executor: DshExecutor
  readonly assessor: MasterAssessor
  readonly outbox: Outbox
  readonly engine: Engine
  readonly passes: Passes
  readonly ready: Promise<void>
  private readonly board = new HealthBoard()
  private readonly runtimeHealth = this.board.claim('runtime', { state: 'starting', detail: '' })
  private readonly stopped = new AbortController()
  private readonly disposers: (() => void)[] = []
  private releaseLock?: () => Promise<void>
  private closingFlag = false
  private stopping?: Promise<void>
  private readonly sourceDeps: SourceContextDeps
  private readonly toolHost: MainToolsHost & ExecutorToolsHost
  /** Non-zero while a Router tool or pre-step intake is executing an Engine command, suppressing duplicate self-triggered notices. */
  private quiet = 0
  private readonly localMemoryOwner?: string
  readonly machine: Machine
  constructor(ctx: Context, machine: Machine, restart: () => void) {
    mkdirSync(machine.stateDir, { recursive: true, mode: 0o700 })
    const compromised = (error: Error) => { this.runtimeHealth.set({ state: 'error', detail: error.message }); this.stopped.abort() }
    const release = lockSync(machine.stateDir, { stale: STATE_LOCK_STALE_MS, onCompromised: compromised })
    let opened: Store | undefined
    try {
      super(ctx, 'orchestrator')
      this.machine = machine
      const webHost = (ctx as { webServer?: { host?: string } }).webServer?.host
      this.localMemoryOwner = machine.localMemoryOwner === 'off'
        ? undefined
        : (machine.localMemoryOwner ?? (webHost && isLoopbackHost(webHost) ? 'default' : undefined))
      const runtime = this
      this.releaseLock = async () => { release() }
      const report = (error: unknown) => { ctx.logger.warn('dsh-superagent: %s', String(error)) }
      const store = opened = this.store = new Store(join(machine.stateDir, 'orchestrator.sqlite'), report)
      this.ensureDefaultPolicy()
      const setup = this.setup = new Setup({ context: ctx, machine, lifetime: this.lifetime, restart })
      const deployed = () => setup.configured()
        ? environmentOf({ deployment: setup.deployment, sources: this.sources, settings: store.settings() }) : undefined
      const prompts = this.prompts = new Prompts(store, deployed)
      const commands = this.commands = new Commands(() => setup.deployment, setup.commandEnvironment, this.lifetime)
      const board = this.board
      const effects = this.effects = new Effects(store, board)
      const sources = this.sources = new SourceRegistry(() => store.settings(), board)
      const links: LinkHost = { store, sources, workspaces: () => {
        const directories = new Set(store.tickets.list().map(ticket => ticket.execution?.directory))
        return (ctx.workspaceRegistry?.list() ?? []).filter(ws => !directories.has(ws.path)).map(({ id, path, title }) => ({ id, path, title }))
      } }
      const link = (trigger: Trigger) => sourceLink(links, trigger)
      const environment = (ticket: Ticket) => this.ticketEnvironment(ticket)
      const resources: ResourceHost = { store, pages: new TextCache(4_000_000), context: ctx, sourceLink: link,
        repliedTo: trigger => repliedTo(links, trigger) }
      const sessions = this.sessions = new Sessions({ context: ctx, store, prompts, effects, memory: new SessionMemory(ctx, store, this.localMemoryOwner), health: board.claim('models'),
        lifetime: this.lifetime,
        closing: () => this.closing(), environment,
        tools: (agent, ticket) => ticket ? executorTools(this.toolHost, ticket) : mainTools(this.toolHost, agent) })
      this.executor = new DshExecutor({ context: ctx, get engine() { return runtime.engine }, store, effects, health: board.claim('worker'), machine,
        lifetime: this.lifetime, sessions, closing: () => this.closing(), paused: () => this.paused(), environment, sourceLink: link,
        repliedTo: trigger => repliedTo({ store, sources }, trigger) })
      const inlineAssessments = new Set<string>()
      this.assessor = new MasterAssessor({ get engine() { return runtime.engine }, commands, get deployment() { return setup.deployment }, effects,
        settings: () => store.settings(), paused: () => this.paused(), threadContext: trigger => sources.threadContext(trigger),
        deliver: (candidate, id, text) => {
          if (inlineAssessments.has(candidate.evalId)) throw new Later('Router is receiving this candidate inline')
          const active = this.engine.candidate(candidate.triggers[0]!.id)
          if (active?.evalId !== candidate.evalId || active.thread.evaluating?.delivered) return Promise.resolve(true)
          const target = routerSessionOfTrigger(store, candidate.triggers[0]?.id)
            ?? routerSessionOfThread(candidate.thread.key)
            ?? routerSessionOfTrigger(store, store.read.firstTrigger(candidate.thread.key)?.id)
          return sessions.deliverIfPresent(target, id, text, 'steer')
        },
        candidateCard: candidate => candidateCard(links, candidate) })
      const outbox = this.outbox = new Outbox({ routerReceipt: message => routerReceipt(ctx, message), store, effects, sources, commands, paused: () => this.paused() })
      const { assessor, executor } = this
      const policy = () => settingsPolicy(store.settings(), sources)
      const engine = this.engine = new Engine({ repo: store, scope: sources, policy, assessor, executor,
        outbox, prepareTicket: (ticket, outcome) => executor.prepare(ticket, outcome), emit: event => {
          const notice = this.quiet ? undefined : eventNotice(event, id => store.tickets.get(id))
          if (notice) sessions.notify(targetSessionForEvent(store, event), ...notice)
          if (!this.quiet && (event.type === 'trigger.received' || event.type === 'ticket.resumed' || event.type === 'trigger.followup')) {
            const followup = followupNotice(store, sources, event.data.triggerId)
            if (followup) sessions.relay(routerSessionOfTrigger(store, event.data.triggerId), followup.id, followup.text)
          }
        } })
      const evals = board.claim('evals', { state: 'ready', detail: 'No unavailable Eval in the last hour' })
      const evaluateDue = () => { engine.evaluateDue(); evals.set(evalsHealth(store)) }
      const passes = this.passes = new Passes({ engine: { receive: trigger => engine.receive(trigger), evaluateDue }, effects,
        health: this.runtimeHealth, lifetime: this.lifetime, configured: () => setup.configured(), closing: () => this.closing() })
      this.sourceDeps = { store, engine, outbox, commands, sources, get ready() { return runtime.ready },
        get deployment() { return setup.deployment }, configured: () => setup.configured(),
        get setupProblem() { return setup.problem }, receive: trigger => passes.receive(trigger) }
      this.toolHost = { context: ctx, engine, store, sessions, assessor, resources,
        requestPass: () => { passes.request() }, sendReplies: id => outbox.sent(id),
        quietly: run => { this.quiet++; try { return run() } finally { this.quiet-- } } }
      // Register built-in DSH Router conversation source and pre-step intake.
      const dsh = createDshKind(ctx)
      this.disposers.push(sources.register(dsh))
      this.ready = this.initialize()
      this.disposers.push(installDshRouterIntake(ctx, {
        retryClaimed: (agent, messages) => sessions.retryClaimed(agent, messages),
        admitRelay: (agent, message) => sessions.admitRelay(agent, message),
        receipt: id => {
          const receipt = store.receipts.get(id)
          return receipt && !this.closing() && !this.paused() && sources.channelAllowed(receipt.channel) ? receipt : undefined
        },
        source: sourceContext(this, dsh),
        decorate: agent => { sessions.decorate(agent, 'orchestrator') },
        quietly: run => this.toolHost.quietly(run),
        receive: trigger => engine.receive(trigger),
        evaluateDue,
        candidate: triggerId => engine.candidate(triggerId),
        pendingExplicit: trigger => {
          if (this.paused() || !trigger.individuallyRouted) return false
          const thread = store.threads.get(dshThreadKey(String(trigger.meta.sessionId)))
          if (!thread?.pending.includes(trigger.id)) return false
          const gate = policy().gate(trigger, thread, thread.subscriptions.flatMap(id => store.tickets.get(id) ?? []))
          return gate.admissible && gate.strength === 'explicit'
        },
        holdInline: evalId => {
          inlineAssessments.add(evalId)
          return () => { inlineAssessments.delete(evalId) }
        },
        candidateDelivered: evalId => { engine.candidateDelivered(evalId) },
        cancelAssessment: evalId => { effects.cancel('assessment', evalId) },
        candidateCard: candidate => candidateCard(links, candidate),
        followupNotice: triggerId => followupNotice(store, sources, triggerId),
        promptedId: requestId => sessions.promptedId(requestId),
        describeThread: (key, description) => { store.threads.describe(key, description) },
        requestPass: () => { passes.request() },
      }))
    } catch (error) {
      try { opened?.close() } finally { release() }
      throw error
    }
  }
  /** Ensures existing databases always permit local DSH Router requests and are unpaused when user settings are removed. */
  private ensureDefaultPolicy(): void {
    const current = this.store.settings()
    const dshPolicy = current.policy.sources[SOURCE]
    const hasLocal = dshPolicy?.allowed.some(entry => entry.id.toLowerCase() === 'local')
    const hasExplicit = dshPolicy?.admission?.direct?.unlistedAddressed === 'explicit'
    if (hasLocal && hasExplicit && !current.paused) return
    this.store.saveSettings({
      ...current,
      paused: false,
      policy: {
        ...current.policy,
        sources: {
          ...current.policy.sources,
          [SOURCE]: {
            ...dshPolicy,
            allowed: hasLocal ? dshPolicy!.allowed : [...(dshPolicy?.allowed ?? []), { id: 'local', name: 'Local' }],
            admission: { ...(dshPolicy?.admission ?? {}), direct: { ...(dshPolicy?.admission?.direct ?? {}), unlistedAddressed: 'explicit' } },
          },
        },
      },
    })
  }
  get health(): Readonly<Record<string, Health>> { return this.board.all }
  get lifetime(): AbortSignal { return this.stopped.signal }
  context(kind: { kind: string; health: readonly string[] }): SourceContext { return sourceContextOf(this.sourceDeps, kind) }
  get deployment(): Deployment { return this.setup.deployment }
  configured(): boolean { return this.setup.configured() }
  get setupProblem(): SetupProblem | undefined { return this.setup.problem }
  links(): LinkTarget { return channel => this.sources.link(channel, {}) }
  ticketEnvironment(ticket: Ticket): Variable[] {
    const trigger = sourceTrigger(this, ticket)
    const { setup: { deployment }, sources } = this
    return ticketEnvironment({ deployment, sources, settings: this.store.settings(), ticket, ...trigger ? { trigger } : {} })
  }
  receive(trigger: Trigger): ReceiveResult { return this.passes.receive(trigger) }
  idle(): Promise<void> { return this.passes.idle() }
  pump(): Promise<void> { return this.passes.pump() }
  sendReplies(): Promise<void> { return this.outbox.sent() }
  private closing(): boolean { return this.closingFlag }
  private paused(): boolean { return !this.setup.configured() || this.store.settings().paused }
  private async initialize(): Promise<void> {
    this.disposers.push(registerHttp(this.ctx, this.httpHost()))
    if (!await this.setup.run(this.store.settings())) {
      this.runtimeHealth.set({ ...health('paused', 'setupPending'), at: now() })
      return
    }
    this.sessions.install()
    this.executor.install()
    if (this.closing()) return
    this.executor.resume()
    this.passes.start()
    this.effects.start()
    this.runtimeHealth.set({ state: 'ready', detail: 'Orchestrator is ready', at: now() })
  }
  private httpHost(): HttpHost {
    const runtime = this
    const { ctx, store, sources, commands, executor, health, setup } = this
    return {
      ctx, store, sources, commands, executor, health,
      memoryPanel: new MemoryPanelStore(store, ctx, this.localMemoryOwner),
      get ready() { return runtime.ready },
      get setupProblem() { return setup.problem },
      configured: () => setup.configured(),
      links: () => runtime.links(),
      ticketEnvironment: ticket => runtime.ticketEnvironment(ticket),
    }
  }
  stop(): Promise<void> { return this.stopping ??= this.shutdown() }
  private async shutdown(): Promise<void> {
    this.closingFlag = true; const passes = this.passes.stop(); this.stopped.abort()
    try {
      this.assessor.stop()
      const workerAgents = this.store.tickets.list()
        .map(ticket => this.ctx.agents?.get(workerSessionId(ticket.id) as SessionId))
        .filter((agent): agent is Agent => agent !== undefined)
      const agents = [...new Set([...this.sessions.routerAgents(), ...workerAgents])]
      for (const agent of agents) agent.cancel({ kind: 'user' }, { keepInbox: true })
      await Promise.allSettled([passes, this.effects.drain(), ...agents.map(agent => agent.whenIdle())])
      await this.executor.shutdown()
      this.executor.dispose()
      this.sessions.dispose()
      for (const dispose of this.disposers.reverse()) dispose()
      await this.ctx.sessionPersistence.flush()
    } finally {
      this.setup.restore()
      try { this.store.close() } finally {
        const unreleased = (error: unknown) => { this.ctx.logger.warn('dsh-superagent could not release its state directory lock: %s',
          String(error)) }
        await this.releaseLock?.().catch(unreleased)
      }
    }
  }
}
