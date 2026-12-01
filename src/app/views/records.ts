/** Shared view projections for tickets, attention lanes, worker activity, threads, decisions, and actors. */
import { z } from 'zod'
import { followupOwners, latestAssignment, latestReport, liveTicket, ticketStage, type ActorRef, type ChannelRef,
  type Decision, type DecisionKind, type Thread, type ThreadFacts, type Ticket, type TicketOutcome, type TicketStage,
  type Trigger } from '../../core/index.ts'
import { allowedSender, listedBot } from '../../policy.ts'
import { ticketsByNumber } from '../cards.ts'
import { KV } from '../../kv.ts'
import { routerSessionOfTicket } from '../../sources/dsh.ts'
import type { ChannelLink, Localized } from '../../sources/kind.ts'
import type { SourceRegistry } from '../../sources/registry.ts'
import { workerSessionId, type LiveWorkerState } from '../../executor/dsh.ts'
import type { Store } from '../store.ts'
import { attribute, markdown, preview } from './text.ts'

export type LinkTarget = (channel: ChannelRef) => ChannelLink
export interface ViewHost {
  store: Store
  archivedRouter?(sessionId: string): boolean
  sources: SourceRegistry
  links: LinkTarget
  liveWorker?: (ticket: Ticket) => LiveWorkerState
}
export const page = <T>(items: T[], offset: number, limit: number) => ({
  items: items.slice(offset, offset + limit),
  total: items.length,
  next_offset: offset + limit < items.length ? offset + limit : null,
})
export const newestFirst = (a: Ticket, b: Ticket) => b.updatedAt.localeCompare(a.updatedAt)

/** Multica-aligned 5-column Kanban status lane placement derived automatically from ticket lifecycle and live worker state. */
export type TicketLane = 'todo' | 'in_progress' | 'in_review' | 'blocked' | 'done'

/** Granular display status phrase inside a ticket's lane. */
export type DisplayStatus =
  | 'needs_input'
  | 'blocked'
  | 'failed'
  | 'delivery_failed'
  | 'starting'
  | 'working'
  | 'background_running'
  | 'retrying'
  | 'awaiting_review'
  | 'idle'
  | TicketOutcome

export type WorkerActivityState = 'active' | 'waiting_input' | 'blocked' | 'idle' | 'exited'

export interface WorkerActivityView {
  state: WorkerActivityState
  /** True only while work is actively turning (turn running, retrying, or background jobs/subagents active). */
  spinning: boolean
  lastActivityAt: string
  lastTool?: string
}

/** Derives a ticket's 5-column Kanban lane, granular display status, and real-time worker activity indicator from durable and live facts. */
export function deriveLaneAndStatus(
  ticket: Ticket,
  stage: TicketStage,
  live?: LiveWorkerState,
): { lane: TicketLane; displayStatus: DisplayStatus; activity: WorkerActivityView } {
  if (ticket.ended) {
    return {
      lane: 'done',
      displayStatus: ticket.ended.outcome,
      activity: { state: 'exited', spinning: false, lastActivityAt: ticket.ended.at },
    }
  }
  if (stage.stage === 'person' && stage.action !== 'review') {
    if (stage.action === 'answer') {
      return {
        lane: 'blocked',
        displayStatus: 'needs_input',
        activity: { state: 'waiting_input', spinning: false, lastActivityAt: ticket.updatedAt },
      }
    }
    if (stage.action === 'delivery') {
      return {
        lane: 'blocked',
        displayStatus: 'delivery_failed',
        activity: { state: 'blocked', spinning: false, lastActivityAt: ticket.delivery?.at ?? ticket.updatedAt },
      }
    }
    return {
      lane: 'blocked',
      displayStatus: stage.action,
      activity: { state: 'blocked', spinning: false, lastActivityAt: ticket.updatedAt },
    }
  }
  if (live?.retrying) {
    return {
      lane: 'in_progress',
      displayStatus: 'retrying',
      activity: { state: 'active', spinning: true, lastActivityAt: ticket.updatedAt },
    }
  }
  if (live?.turnRunning) {
    return {
      lane: 'in_progress',
      displayStatus: 'working',
      activity: {
        state: 'active',
        spinning: true,
        lastActivityAt: ticket.updatedAt,
        ...(live.lastTool ? { lastTool: live.lastTool } : {}),
      },
    }
  }
  if (live && (live.settling || live.runningJobs > 0 || live.runningSubagents > 0)) {
    return {
      lane: 'in_progress',
      displayStatus: 'background_running',
      activity: { state: 'active', spinning: true, lastActivityAt: ticket.updatedAt },
    }
  }
  if (stage.stage === 'working') {
    const assignment = latestAssignment(ticket)
    const starting = !assignment || assignment.state === 'pending' || !assignment.startedAt
    if (starting) {
      return {
        lane: 'todo',
        displayStatus: 'starting',
        activity: { state: 'idle', spinning: false, lastActivityAt: ticket.updatedAt },
      }
    }
    return {
      lane: 'in_progress',
      displayStatus: 'working',
      activity: { state: 'active', spinning: true, lastActivityAt: ticket.updatedAt },
    }
  }
  if (stage.stage === 'person' && stage.action === 'review') {
    return {
      lane: 'in_review',
      displayStatus: 'awaiting_review',
      activity: { state: 'idle', spinning: false, lastActivityAt: ticket.updatedAt },
    }
  }
  return {
    lane: 'in_review',
    displayStatus: 'idle',
    activity: { state: 'idle', spinning: false, lastActivityAt: ticket.updatedAt },
  }
}

/** Total elapsed runtime in milliseconds across a ticket's assignments. */
export function ticketDurationMs(ticket: Ticket, nowMs = Date.now()): number {
  let total = 0
  for (const item of ticket.assignments) {
    if (!item.startedAt) continue
    const start = Date.parse(item.startedAt)
    const endIso = item.endedAt ?? (item.state === 'running' && item.report && item.report.state !== 'progress' ? item.report.at : item.idleAt)
    const end = endIso ? Date.parse(endIso) : (ticket.ended ? Date.parse(ticket.ended.at) : nowMs)
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) total += end - start
  }
  return total
}

/** Sender projection for the UI; automated notices have an empty `id` and no `name`. */
export interface ActorView { source: string; id: string; name?: Localized }
/** The tickets whose worker decides a person's follow-up (see `followupOwners`). */
export type Owners = (trigger: Trigger) => string[]
export function ownersOf(store: Pick<Store, 'tickets' | 'threads' | 'triggers'>): Owners {
  const once = <T>(read: (id: string) => T) => {
    const seen = new Map<string, T>()
    return (id: string) => { if (!seen.has(id)) seen.set(id, read(id)); return seen.get(id) as T }
  }
  const records = { tickets: { get: once(id => store.tickets.get(id)) }, threads: { get: once(key => store.threads.get(key)) },
    triggers: store.triggers }
  return trigger => followupOwners(trigger, records)
}

export interface Snapshot extends ViewHost {
  threadsOf(ticketId: string): Thread[]
  ticketNumber(ticketId: string): number
  rule(id: string): { id: string; name: string }
  actor(actor: ActorRef, human?: boolean): ActorView
  defaultModel?: string
  owners: Owners
}
export function snapshot(host: ViewHost): Snapshot {
  const { store, sources } = host
  let subscribed: Map<string, Thread[]> | undefined
  let numbers: Map<string, number> | undefined
  const threadsOf = (ticketId: string) => {
    if (!subscribed) {
      subscribed = new Map()
      for (const thread of store.read.subscribedThreads()) for (const id of thread.subscriptions) subscribed.set(id,
        [...subscribed.get(id) ?? [], thread])
    }
    return subscribed.get(ticketId) ?? []
  }
  const ticketNumber = (ticketId: string) => {
    if (!numbers) {
      numbers = new Map()
      const ordered = ticketsByNumber(store.tickets.list())
      ordered.forEach((item, index) => { numbers!.set(item.id, index + 1) })
    }
    return numbers.get(ticketId) ?? 0
  }
  const settings = store.settings()
  const configuredModel = settings.executor.model
    ? `${settings.executor.model.provider}/${settings.executor.model.model}`
    : undefined
  const rules = new Map(settings.policy.rules.map(rule => [rule.id, rule.name]))
  const named = (name: string) => ({ zh: name, en: name })
  const actor = ({ source, id }: ActorRef, human?: boolean): ActorView => {
    if (!id) return { source, id }
    const entry = allowedSender(settings, { source, id }) ?? listedBot(settings, { source, id })
    if (entry) return { source, id, name: named(entry.name || entry.id) }
    const unnamed = sources.kind(source)?.policy?.unnamed
    return { source, id, name: unnamed ? human === false ? unnamed.bot : unnamed.person : named(id) }
  }
  return {
    ...host,
    threadsOf,
    ticketNumber,
    rule: id => ({ id, name: rules.get(id) ?? id }),
    actor,
    ...(configuredModel ? { defaultModel: configuredModel } : {}),
    owners: ownersOf(store),
  }
}

export const awaitingEval = ({ store, owners }: { store: Pick<Store, 'triggers'>; owners: Owners }, thread: Thread): string[] =>
  thread.pending.filter(id => {
    const trigger = store.triggers.get(id)
    return !trigger || !owners(trigger).length
  })

/** Single-line summary of why a ticket in the `person` stage is waiting on human action. */
function ticketNote(ticket: Ticket, stage: TicketStage): { text: string; error: boolean } | undefined {
  if (stage.stage !== 'person') return undefined
  if (stage.action === 'answer' && ticket.attention) return { text: preview(ticket.attention.question), error: false }
  if (stage.action === 'delivery' && ticket.delivery) return { text: preview(ticket.delivery.error), error: true }
  const summary = latestReport(ticket)?.summary
  if ((stage.action !== 'blocked' && stage.action !== 'failed') || !summary) return undefined
  return { text: preview(summary.split('\n')[0]!), error: stage.action === 'failed' }
}

export interface TicketSummaryOptions {
  number?: number
  routerSessionId?: string
  routerTitle?: string
  originPreview?: string
  lastUserMessageAt?: string
  live?: LiveWorkerState
  defaultModel?: string
}

export function ticketSummary(ticket: Ticket, options: TicketSummaryOptions = {}) {
  const stage = ticketStage(ticket)
  const note = ticketNote(ticket, stage)
  const state = liveTicket(ticket) ? 'open' as const : 'ended' as const
  const { lane, displayStatus, activity } = deriveLaneAndStatus(ticket, stage, options.live)
  const model = options.live?.model ?? options.defaultModel
  return {
    id: ticket.id,
    number: options.number ?? 1,
    title: ticket.title,
    state,
    ...stage,
    lane,
    displayStatus,
    activity,
    ...(note ? { note } : {}),
    originPreview: options.originPreview ?? '',
    worktreeName: ticket.execution?.name ?? '',
    strength: ticket.mandate.strength,
    ended: ticket.ended,
    attention: ticket.attention && { ...ticket.attention, question: markdown(ticket.attention.question) },
    assignments: ticket.assignments.length,
    inputs: ticket.inputs.length,
    undelivered: ticket.undelivered.length,
    deliveryError: attribute(ticket.delivery?.error),
    sessionId: ticket.assignments.some(item => item.startedAt) ? workerSessionId(ticket.id) : '',
    routerSessionId: options.routerSessionId ?? '',
    routerTitle: options.routerTitle ?? '',
    ...(model ? { model } : {}),
    background: {
      runningJobs: options.live?.runningJobs ?? 0,
      runningSubagents: options.live?.runningSubagents ?? 0,
    },
    durationMs: ticketDurationMs(ticket),
    ...(options.lastUserMessageAt ? { lastUserMessageAt: options.lastUserMessageAt } : {}),
    directory: attribute(ticket.execution?.directory),
    summary: latestReport(ticket)?.summary ?? '',
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  }
}
export type TicketSummaryView = ReturnType<typeof ticketSummary>

function threadUrl(store: Store, thread: Thread): string | undefined {
  return attribute(thread.meta.url) ?? store.read.firstTrigger(thread.key)?.url
}
export function threadFacts(store: Store, thread: Thread) {
  const url = threadUrl(store, thread)
  return { key: thread.key, source: thread.ref.source, title: threadTitle(store, thread), ...url ? { url } : {}, facts: (thread.meta.facts ?? {}) as ThreadFacts }
}
export type ThreadFactsView = ReturnType<typeof threadFacts>

export function ticketLine(view: Snapshot, ticket: Ticket) {
  const originTrigger = view.store.triggers.get(ticket.origin.triggerId)
  const routerSessionId = routerSessionOfTicket(view.store, ticket) ?? ''
  const routerThread = routerSessionId ? view.store.threads.get(`dsh:${routerSessionId}`) : undefined
  const threads = view.threadsOf(ticket.id).map(thread => threadFacts(view.store, thread))
  const routerTitle = routerThread ? threadTitle(view.store, routerThread) : (threads[0]?.title ?? '')
  const humanTimes = [
    ...(originTrigger?.human ? [originTrigger.at] : []),
    ...ticket.inputs.filter(item => item.kind === 'trigger' && item.human).map(item => item.at),
  ]
  const lastUserMessageAt = humanTimes.length ? humanTimes.reduce((a, b) => a > b ? a : b) : undefined
  const live = view.liveWorker?.(ticket)
  const availability = (id: string) => {
    const cached = id ? view.store.get(KV.sessions.routerAvailability(id)) : undefined
    const archived = view.archivedRouter?.(id)
    if (archived) return 'archived' as const
    return cached === 'archived' && archived === false ? undefined : cached
  }
  const answerSession = ticket.attention && routerSessionOfTicket(view.store, ticket, ticket.attention.triggerId)
  const answerState = answerSession && availability(answerSession)
  return {
    routerAvailability: availability(routerSessionId),
    answerSession: answerState === 'missing' || answerState === 'archived' ? undefined : answerSession,
    ...ticketSummary(ticket, {
      number: view.ticketNumber(ticket.id),
      routerSessionId,
      routerTitle,
      originPreview: originTrigger ? preview(originTrigger.text, 160) : '',
      ...(lastUserMessageAt ? { lastUserMessageAt } : {}),
      ...(live ? { live } : {}),
      ...(view.defaultModel ? { defaultModel: view.defaultModel } : {}),
    }),
    threads,
  }
}

export function threadTitle(store: Pick<Store, 'read'>, thread: Thread): string {
  const label = attribute(thread.meta.label)
  if (label) return label
  const first = store.read.firstTrigger(thread.key, true) ?? store.read.firstTrigger(thread.key)
  return first ? preview(first.text, 80) : thread.key
}

function latestOnThread(view: Snapshot, thread: Thread) {
  const trigger = view.store.read.threadTriggers(thread.key, 1)[0]
  if (!trigger) return undefined
  return { actor: view.actor(trigger.actor, trigger.human), human: trigger.human, at: trigger.at, preview: preview(trigger.text, 120) }
}
export type ThreadStage = 'error' | 'evaluating' | 'queued' | 'subscribed' | 'dormant' | 'unsubscribed'
function threadStage(thread: Thread, pending: number, tickets: { state: string }[]): ThreadStage {
  if (attribute(thread.meta.pollError)) return 'error'
  if (thread.evaluating) return 'evaluating'
  if (pending) return 'queued'
  if (tickets.some(ticket => ticket.state === 'open')) return 'subscribed'
  return tickets.length ? 'dormant' : 'unsubscribed'
}
export function threadSummary(view: Snapshot, thread: Thread) {
  const { store } = view
  const tickets = thread.subscriptions.map(id => {
    const ticket = store.tickets.get(id)
    return { id, title: ticket?.title ?? id, state: !ticket ? 'unknown' : liveTicket(ticket) ? 'open' : 'ended' }
  })
  const pending = awaitingEval(view, thread).length
  return { key: thread.key, source: thread.ref.source, title: threadTitle(store, thread), stage: threadStage(thread, pending, tickets),
    latest: latestOnThread(view, thread), lastAt: thread.lastAt ?? thread.createdAt, createdAt: thread.createdAt,
    subscriptions: thread.subscriptions.length, tickets,
    evaluating: thread.evaluating ? { id: thread.evaluating.id, strength: thread.evaluating.strength, triggers: thread.evaluating.triggerIds.length, startedAt: thread.evaluating.startedAt, deadline: thread.evaluating.deadline } : undefined,
    pending, pollError: attribute(thread.meta.pollError), url: threadUrl(store, thread),
    facts: (thread.meta.facts ?? {}) as ThreadFacts }
}
export type ThreadSummaryView = ReturnType<typeof threadSummary>

export function channelLink({ store, links }: ViewHost, channel: ChannelRef) {
  const { url, label, triggerId } = links(channel)
  return { source: channel.source, url: (triggerId && store.triggers.get(triggerId)?.url) || url, label }
}

const AuditSchema = z.object({
  would_accept: z.boolean().optional().catch(undefined),
  rule_assessments: z.array(z.object({ rule_id: z.string(), matched: z.boolean(), reason: z.string() })).optional().catch(undefined),
  matches: z.array(z.object({ rule_id: z.string(), reason: z.string() })).optional().catch(undefined),
  direction: z.object({ implementation_requested: z.boolean(), target_basis: z.string(), requires_design_decision: z.boolean(),
    evidence: z.string() }).optional().catch(undefined),
}).catch({})
export type DecisionOutcome = DecisionKind | 'wouldAccept'
const outcomeOf = (decision: Decision): DecisionOutcome =>
  decision.kind === 'ignore' && AuditSchema.parse(decision.audit ?? {}).would_accept ? 'wouldAccept' : decision.kind
export function decisionView(view: Snapshot, decision: Decision) {
  const { store } = view
  const thread = store.threads.get(decision.threadKey)
  const texts = decision.triggerIds.flatMap(id => { const trigger = store.triggers.get(id); return trigger ? [preview(trigger.text)] : [] })
  const audit = AuditSchema.parse(decision.audit ?? {})
  const judged = audit.rule_assessments ?? audit.matches?.map(match => ({ ...match, matched: true })) ?? []
  return { id: decision.id, kind: decision.kind, outcome: outcomeOf(decision), reason: decision.reason, at: decision.at,
    strength: decision.strength, ticketId: decision.ticketId, triggerIds: decision.triggerIds, thread: decision.threadKey,
    rules: judged.map(rule => ({ ...view.rule(rule.rule_id), matched: rule.matched, reason: rule.reason })),
    ...audit.direction ? { direction: audit.direction } : {},
    ...thread ? { threadTitle: threadTitle(store, thread) } : {}, preview: texts.join(' / '),
    ticketTitle: decision.ticketId ? store.tickets.get(decision.ticketId)?.title : undefined }
}
export type DecisionView = ReturnType<typeof decisionView>
