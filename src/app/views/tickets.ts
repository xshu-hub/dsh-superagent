/** Read-only task panel projections: attention-lane ticket lists, search, board telemetry counts, timeline, and detail views. */
import { latestReport, liveTicket, reasonText, threadKey, ticketStage, type AcceptMode, type AdmissionCell, type Decision,
  type MandateBasis, type ReportState, type Strength, type Thread, type Ticket, type TicketEndBy, type TicketOutcome }
  from '../../core/index.ts'
import type { Health } from '../../sources/host.ts'
import { workerSessionId } from '../../executor/dsh.ts'
import type { Store } from '../store.ts'
import { awaitingEval, channelLink, decisionView, deriveLaneAndStatus, newestFirst, ownersOf, page, snapshot, threadSummary,
  ticketLine, type ActorView, type Snapshot, type TicketLane, type ViewHost } from './records.ts'
import { markdown, preview } from './text.ts'

export type TicketFilterKey = 'all' | 'open' | 'ended' | TicketLane | 'person' | 'working' | 'idle'

export type BasisFact =
  | { name: 'addressed'; value: 'mention' | 'direct' } | { name: 'followup' } | { name: 'admission'; value: AdmissionCell } | { name: 'observation' }
  | { name: 'mode'; value: AcceptMode } | { name: 'rules'; value: { id: string; name: string }[] } | { name: 'sender'; value: string }
  | { name: 'legacyAuthority'; value: string } | { name: 'bot' }

export function basisFacts(basis: MandateBasis, rule: Snapshot['rule']): { facts: BasisFact[]; legacy: boolean } {
  const facts: BasisFact[] = []
  if (basis.sender) facts.push({ name: 'sender', value: basis.sender })
  if (basis.via === 'bot') facts.push({ name: 'bot' })
  if (basis.via !== 'followup' && basis.addressed) facts.push({ name: 'addressed', value: basis.addressed })
  if (basis.via === 'followup' && !basis.authority) facts.push({ name: 'followup' })
  if (basis.via === 'admission') facts.push({ name: 'admission', value: basis.cell })
  const observation = basis.via === 'admission' || basis.via === 'listed' || basis.via === 'bot' ? basis.observation : undefined
  if (observation && basis.via !== 'bot') facts.push({ name: 'observation' })
  if (observation?.mode) facts.push({ name: 'mode', value: observation.mode })
  if (basis.rules?.length) facts.push({ name: 'rules', value: basis.rules.map(rule) })
  const authority = basis.via === 'followup' || basis.via === 'listed' ? basis.authority : undefined
  if (authority) facts.push({ name: 'legacyAuthority', value: authority })
  return { facts, legacy: authority !== undefined }
}

/** Reports error health when any thread has an undismissed `unavailable` eval from the last hour without a newer decision or active eval. */
export function evalsHealth(store: Store, now = Date.now()): Health {
  const since = new Date(now - 3_600_000).toISOString()
  const seen = new Set<string>()
  const queue = { store, owners: ownersOf(store) }
  const open: { thread: Thread; decision: Decision }[] = store.read.decisionsOfKinds(['unavailable'], 200)
    .filter(decision => decision.at >= since)
    .flatMap(decision => {
      if (seen.has(decision.threadKey)) return []
      seen.add(decision.threadKey)
      const thread = store.threads.get(decision.threadKey)
      if (!thread || thread.evaluating || awaitingEval(queue, thread).length || decision.dismissed) return []
      if (store.decisions.byThread(thread.key).at(-1)?.id !== decision.id) return []
      return [{ thread, decision }]
    })
  if (!open.length) return { state: 'ready', detail: 'No unavailable Eval in the last hour' }
  const latest = open[0]!.decision
  return { state: 'error', at: latest.at, detail: `${open.length} Eval(s) unavailable in the last hour without a later judgement; `
    + `the latest on ${latest.threadKey}: ${reasonText(latest.reason)}` }
}

function matchesFilter(view: Snapshot, ticket: Ticket, state: TicketFilterKey): boolean {
  if (state === 'all') return true
  if (state === 'open') return liveTicket(ticket)
  if (state === 'ended' || state === 'done') return !liveTicket(ticket)
  const stage = ticketStage(ticket)
  if (state === 'person' || state === 'working' || state === 'idle') return stage.stage === state
  const { lane } = deriveLaneAndStatus(ticket, stage, view.liveWorker?.(ticket))
  return lane === state
}

export function ticketList(host: ViewHost, state: TicketFilterKey, offset: number, limit: number) {
  const view = snapshot(host)
  const { store } = view
  const source = state === 'all' || state === 'ended' || state === 'done' ? store.tickets.list() : store.tickets.open()
  const tickets = source.filter(ticket => matchesFilter(view, ticket, state)).sort(newestFirst)
  const result = page(tickets, offset, limit)
  return { ...result, items: result.items.map(ticket => ticketRow(view, ticket)) }
}
export type TicketListView = ReturnType<typeof ticketList>

export function ticketRow(view: Snapshot, ticket: Ticket) {
  const line = ticketLine(view, ticket)
  const channel = ticket.channels[0]
  const reply = line.stage === 'person' && channel ? channelLink(view, channel) : undefined
  return { ...line, ...reply ? { reply } : {} }
}

/** Searches tickets by title, summary, origin prompt, attention question, SA-# number, ID, worktree name, or session/thread reference. */
export function ticketSearch(host: ViewHost, query: string) {
  const value = query.trim()
  if (!value) return { tickets: [] }
  const view = snapshot(host)
  const { store, sources } = view
  const named = sources.find(value)
  const lower = value.toLowerCase().replace(/^(?:sa-|#)/, '')
  const reaches = (ticket: Ticket) => [...(ticket.follows ?? []).map(follow => follow.thread),
    ...view.threadsOf(ticket.id).map(thread => thread.key)]
  const matches = (ticket: Ticket) => {
    const row = ticketLine(view, ticket)
    if (String(row.number) === lower || `sa-${row.number}` === value.toLowerCase()) return true
    if (ticket.id.toLowerCase().startsWith(lower) || ticket.id.toLowerCase().includes(lower)) return true
    if (ticket.title.toLowerCase().includes(lower)) return true
    if (row.worktreeName.toLowerCase().includes(lower)) return true
    if (row.originPreview.toLowerCase().includes(lower)) return true
    if ((latestReport(ticket)?.summary ?? '').toLowerCase().includes(lower)) return true
    if ((ticket.attention?.question ?? '').toLowerCase().includes(lower)) return true
    if (row.sessionId.toLowerCase().includes(lower) || row.routerSessionId.toLowerCase().includes(lower)) return true
    return reaches(ticket).some(key => named.threads.includes(key) || key.toLowerCase().includes(lower))
  }
  const tickets = store.tickets.list().filter(matches).sort(newestFirst).slice(0, 20).map(ticket => ticketRow(view, ticket))
  return { tickets }
}
export type SearchView = ReturnType<typeof ticketSearch>

/** Live counts across Multica-aligned Kanban columns and active background resources for the header bar. */
export interface BoardCounts {
  todo: number
  inProgress: number
  inReview: number
  blocked: number
  done: number
  activeAgents: number
  backgroundTasks: number
}

export function boardCounts(host: ViewHost): BoardCounts {
  const all = host.store.tickets.list()
  let todo = 0, inProgress = 0, inReview = 0, blocked = 0, done = 0, activeAgents = 0, backgroundTasks = 0
  for (const ticket of all) {
    if (ticket.ended) { done++; continue }
    const stage = ticketStage(ticket)
    const live = host.liveWorker?.(ticket)
    const { lane, activity } = deriveLaneAndStatus(ticket, stage, live)
    if (lane === 'todo') todo++
    else if (lane === 'in_progress') inProgress++
    else if (lane === 'blocked') blocked++
    else inReview++
    if (activity.spinning) activeAgents++
    if (live) backgroundTasks += live.runningJobs + live.runningSubagents
  }
  return { todo, inProgress, inReview, blocked, done, activeAgents, backgroundTasks }
}

export type TicketTimelineItem =
  | { id: string; kind: 'origin'; at: string; actor: ActorView; text: string; thread: string }
  | { id: string; kind: 'decision'; at: string; strength: Strength; scope: string; rules: string[] }
  | { id: string; kind: 'assignment'; at: string; number: number; state: string; durationMs: number; endedReason?: string }
  | { id: string; kind: 'input'; at: string; inputKind: string; actor?: ActorView; human?: boolean; text?: string; delivered: boolean; handback?: string }
  | { id: string; kind: 'question'; at: string; question: string }
  | { id: string; kind: 'report'; at: string; assignmentNumber: number; reportState: ReportState; summary: string }
  | { id: string; kind: 'ended'; at: string; by: TicketEndBy; outcome: TicketOutcome; reason?: string }

function assignmentDurationMs(item: Ticket['assignments'][number], ticketEndedAt?: string, nowMs = Date.now()): number {
  if (!item.startedAt) return 0
  const start = Date.parse(item.startedAt)
  const endIso = item.endedAt ?? (item.state === 'running' && item.report && item.report.state !== 'progress' ? item.report.at : item.idleAt) ?? ticketEndedAt
  const end = endIso ? Date.parse(endIso) : nowMs
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0
}

/** Builds a chronological activity timeline uniting origin request, routing decision, runs, follow-up inputs, reports, and completion. */
export function buildTicketTimeline(view: Snapshot, ticket: Ticket): TicketTimelineItem[] {
  const { store } = view
  const items: TicketTimelineItem[] = []
  const origin = store.triggers.get(ticket.origin.triggerId)
  if (origin) {
    items.push({
      id: `origin:${origin.id}`,
      kind: 'origin',
      at: origin.at || ticket.createdAt,
      actor: view.actor(origin.actor, origin.human),
      text: markdown(origin.text),
      thread: origin.threads[0] ? threadKey(origin.threads[0]) : '',
    })
  }
  const decision = store.decisions.get(ticket.decisionId)
  if (decision) {
    items.push({
      id: `decision:${decision.id}`,
      kind: 'decision',
      at: decision.at || ticket.createdAt,
      strength: ticket.mandate.strength,
      scope: ticket.mandate.scope,
      rules: (ticket.mandate.basis.rules ?? []).map(id => view.rule(id).name),
    })
  }
  ticket.assignments.forEach((item, index) => {
    const number = index + 1
    items.push({
      id: `assignment:${item.id}`,
      kind: 'assignment',
      at: item.startedAt ?? item.createdAt,
      number,
      state: item.state,
      durationMs: assignmentDurationMs(item, ticket.ended?.at),
      ...(item.endedReason ? { endedReason: item.endedReason } : {}),
    })
    if (item.report) {
      items.push({
        id: `report:${item.id}`,
        kind: 'report',
        at: item.report.at,
        assignmentNumber: number,
        reportState: item.report.state,
        summary: markdown(item.report.summary),
      })
    }
  })
  for (const input of ticket.inputs) {
    const trigger = input.kind === 'trigger' ? store.triggers.get(input.triggerId) : undefined
    const handback = trigger && store.triggers.disposition(trigger.id)?.handbacks?.find(h => h.ticketId === ticket.id)?.reason
    const text = trigger
      ? markdown(trigger.text)
      : (input.kind === 'text' || input.kind === 'note') ? markdown(input.text) : undefined
    items.push({
      id: `input:${input.id}`,
      kind: 'input',
      at: input.at,
      inputKind: input.kind,
      ...(trigger ? { actor: view.actor(trigger.actor, trigger.human), human: trigger.human } : {}),
      ...(text ? { text } : {}),
      delivered: !ticket.undelivered.includes(input.id),
      ...(handback ? { handback } : {}),
    })
  }
  if (ticket.attention) {
    const at = latestReport(ticket)?.at ?? ticket.updatedAt
    items.push({
      id: `question:${ticket.attention.id}`,
      kind: 'question',
      at,
      question: markdown(ticket.attention.question),
    })
  }
  if (ticket.ended) {
    items.push({
      id: `ended:${ticket.id}`,
      kind: 'ended',
      at: ticket.ended.at,
      by: ticket.ended.by,
      outcome: ticket.ended.outcome,
      ...(ticket.ended.reason ? { reason: ticket.ended.reason } : {}),
    })
  }
  return items.sort((a, b) => {
    const ta = Date.parse(a.at), tb = Date.parse(b.at)
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb
    return a.at.localeCompare(b.at)
  })
}

export function ticketDetail(host: ViewHost, id: string) {
  const { store } = host
  const ticket = store.tickets.get(id)
  if (!ticket) return undefined
  const view = snapshot(host)
  const { stage } = ticketStage(ticket)
  const decision = store.decisions.get(ticket.decisionId)
  const originTrigger = store.triggers.get(ticket.origin.triggerId)
  const input = (value: Ticket['inputs'][number]) => {
    const trigger = value.kind === 'trigger' ? store.triggers.get(value.triggerId) : undefined
    const handback = trigger && store.triggers.disposition(trigger.id)?.handbacks?.find(item => item.ticketId === id)
    const shown = trigger && { id: trigger.id, actor: view.actor(trigger.actor, trigger.human), human: trigger.human,
      preview: preview(trigger.text), thread: threadKey(trigger.threads[0]!),
      ...handback ? { handback: { reason: handback.reason, at: handback.at } } : {} }
    const text = (value.kind === 'text' || value.kind === 'note') && value.text ? { text: markdown(value.text) } : {}
    return { ...value, ...text, delivered: !ticket.undelivered.includes(value.id), ...shown ? { trigger: shown } : {} }
  }
  const human = ticket.mandate.basis.via !== 'bot'
  return {
    ...ticketLine(view, ticket),
    originPrompt: originTrigger ? markdown(originTrigger.text) : '',
    originActor: originTrigger ? view.actor(originTrigger.actor, originTrigger.human) : view.actor(ticket.mandate.actor, human),
    originAt: originTrigger?.at ?? ticket.createdAt,
    mandate: { ...ticket.mandate, actor: view.actor(ticket.mandate.actor, human) },
    basis: basisFacts(ticket.mandate.basis, view.rule),
    channels: ticket.channels.map(channel => channelLink(view, channel)),
    decision: decision ? decisionView(view, decision) : undefined,
    assignments: ticket.assignments.map((assignment, index) => ({
      ...assignment,
      number: index + 1,
      durationMs: assignmentDurationMs(assignment, ticket.ended?.at),
      ...assignment.startedAt ? { ref: workerSessionId(ticket.id) } : {},
      ...assignment.state === 'running' && assignment.report && assignment.report.state !== 'progress' && stage !== 'working'
        ? { turnEndedAt: assignment.report.at } : {},
    })),
    inputs: ticket.inputs.slice().reverse().map(input),
    threads: view.threadsOf(id).map(thread => ({
      ...threadSummary(view, thread),
      ...thread.context?.includes(id) ? { context: true as const } : {},
    })),
    timeline: buildTicketTimeline(view, ticket),
  }
}
export type TicketDetailView = NonNullable<ReturnType<typeof ticketDetail>>
