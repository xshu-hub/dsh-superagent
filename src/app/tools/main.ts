/** Router Session tools for routing triggers, assessing candidates, reading ticket context, and recording replies. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { basename, isAbsolute } from 'node:path'
import { z } from 'zod'
import { UserError, followupOwners, reasonText, type Decision, type DecisionKind, type EngineForMainSession, type EngineForPeople }
  from '../../core/index.ts'
import { IM_WORDS, NOTE_WORDS, wordCount } from '../../infra/text.ts'
import { isRouterSession, routerSessionOfChannel } from '../../sources/dsh.ts'
import { AssessmentSchema, EvalReadSchema, WorktreeNameSchema, type MasterAssessor } from '../assessment.ts'
import { ticketCard } from '../cards.ts'
import { readResource, type MainResourceHost, type ResourceHost } from '../resources.ts'
import type { Sessions } from '../sessions.ts'
import type { Store } from '../store.ts'
import { AcknowledgementSchema, readTool, tool, type Tool } from './tool.ts'

const RoutingNoteSchema = z.string().trim()
  .refine(text => wordCount(text) <= NOTE_WORDS, `Routing note must not exceed ${NOTE_WORDS} words (Chinese uses word segmentation). Shorten it; do not split it across deliveries.`)
  .describe(`Optional routing background or explicit human constraint, at most ${NOTE_WORDS} words. Never add implementation instructions or replace the original source.`)

export interface MainToolsHost {
  readonly context: Context
  readonly engine: Pick<EngineForMainSession, 'decide' | 'split' | 'attach' | 'reply' | 'requestStatus' | 'note'> & EngineForPeople
  readonly store: Pick<Store, 'tickets' | 'triggers' | 'threads' | 'atomic' | 'receipts' | 'settings'>
  readonly sessions: Pick<Sessions, 'modelRetry'>
  readonly assessor: Pick<MasterAssessor, 'context' | 'read' | 'decide'>
  readonly resources: ResourceHost
  requestPass(): void
  sendReplies(id: string): Promise<void>
  quietly<T>(run: () => T): T
}

function routed(host: MainToolsHost, result: { decision?: DecisionKind; reason: string; ticketId?: string | undefined }) {
  host.requestPass()
  const ticket = result.ticketId ? host.store.tickets.get(result.ticketId) : undefined
  return { ...(result.decision ? { decision: result.decision } : {}), reason: result.reason,
    ...(ticket ? { ticket: ticketCard(ticket) } : {}) }
}
const fromDecision = (decision: Decision) => ({ decision: decision.kind, reason: reasonText(decision.reason), ticketId: decision.ticketId })

const RouteItemSchema = z.object({
  kind: z.enum(['accept', 'attach', 'ignore', 'stop']),
  trigger_id: z.string().describe('The candidate card\'s trigger_id; deciding it decides its batch.'),
  ticket_id: z.string().nullish().describe('attach and stop: the ticket.'),
  title: z.string().nullish().describe('accept: a short label of at most 200 characters describing the original request; no added requirements or implementation advice.'),
  workspace_id: z.string().nullish().describe('accept: registered project ID when no explicit project path was selected.'),
  workspace_path: z.string().nullish().describe('accept: absolute project directory explicitly requested by the user, including an unregistered one. Takes precedence over workspace_id.'),
  worktree_name: z.string().nullish().describe(`accept: ${WorktreeNameSchema.description ?? ''}`),
  acknowledgement: z.string().nullish().describe(`accept: one brief sentence of at most ${IM_WORDS} words naming the concrete change and intended result in the source language. Tool calls record receipts only; include its exact text as a separate paragraph in your assistant reply to the user. No generic I will handle it.`),
  note: z.string().nullish().describe(`accept and attach: ${RoutingNoteSchema.description ?? ''}`),
  reason: z.string().nullish().describe('ignore and stop: why, at most 500 characters; an ignore needs it.'),
}).strict()
type RouteItem = z.infer<typeof RouteItemSchema>
type Kind = RouteItem['kind']
type Field = Exclude<keyof RouteItem, 'kind' | 'trigger_id'>
const FIELDS: Record<Field, { check: z.ZodType; reads: readonly Kind[]; needs: readonly Kind[] }> = {
  ticket_id: { check: z.string(), reads: ['attach', 'stop'], needs: ['attach', 'stop'] },
  title: { check: z.string().max(200), reads: ['accept'], needs: ['accept'] },
  workspace_id: { check: z.string().min(1), reads: ['accept'], needs: [] },
  workspace_path: { check: z.string().min(1), reads: ['accept'], needs: [] },
  worktree_name: { check: WorktreeNameSchema, reads: ['accept'], needs: ['accept'] },
  acknowledgement: { check: AcknowledgementSchema, reads: ['accept'], needs: ['accept'] },
  note: { check: RoutingNoteSchema, reads: ['accept', 'attach'], needs: [] },
  reason: { check: z.string().max(500), reads: ['ignore', 'stop'], needs: ['ignore'] },
}
function invalid(item: RouteItem): string | undefined {
  for (const [field, { check, reads, needs }] of Object.entries(FIELDS) as [Field, typeof FIELDS[Field]][]) {
    const value = item[field]
    if (!reads.includes(item.kind)) continue
    if (value === undefined || value === null || value.trim() === '') {
      if (needs.includes(item.kind)) return `${item.kind} needs ${field}`
      continue
    }
    const checked = check.safeParse(value)
    if (!checked.success) return `${field}: ${checked.error.issues[0]?.message ?? 'invalid'}`
  }
  return undefined
}
type Routed = { decision?: DecisionKind; reason: string; ticketId?: string | undefined; triggerIds?: readonly string[] }

function route(host: MainToolsHost, item: RouteItem, decided: ReadonlyMap<string, string>): Routed | { refused: string } {
  const note = item.note ? { note: item.note } : {}
  const earlier = decided.get(item.trigger_id)
  if (earlier && item.kind === 'ignore') return { refused: `Decided in this call with ${earlier}, whose Decision took its batch` }
  switch (item.kind) {
    case 'accept': {
      const before = host.store.triggers.disposition(item.trigger_id)?.decisionId
      const decision = host.engine.decide(item.trigger_id, { kind: 'accept', title: item.title!, scope: item.title!, reason: { code: 'explicitRouted' },
        acknowledgement: item.acknowledgement!, name: item.worktree_name!, ...(item.workspace_id ? { workspaceId: item.workspace_id } : {}), ...note })
      if (decision.kind !== 'accept' || !decision.ticketId) return { refused: `Ticket was not created: ${reasonText(decision.reason)}` }
      if (decision.id === before) {
        return { decision: 'accept', reason: `Already accepted as ${decision.ticketId}; title and acknowledgement unchanged`, ticketId: decision.ticketId }
      }
      return { ...fromDecision(decision), triggerIds: decision.triggerIds }
    }
    case 'attach': {
      const ticket = host.quietly(() => host.engine.attach(item.ticket_id!, item.trigger_id, item.note ?? undefined))
      return { reason: 'Attached: the ticket follows the trigger\'s thread and receives the trigger', ticketId: ticket.id }
    }
    case 'stop': {
      const decision = host.engine.decide(item.trigger_id, { kind: 'stop', ticketId: item.ticket_id!, reason: item.reason || { code: 'humanStop' } })
      return { ...fromDecision(decision), triggerIds: decision.triggerIds }
    }
    case 'ignore': {
      const decision = host.engine.decide(item.trigger_id, { kind: 'ignore', reason: item.reason! })
      return { ...fromDecision(decision), triggerIds: decision.triggerIds }
    }
  }
}

function routeTool(host: MainToolsHost, agent: Agent): Tool {
  return tool({
    name: 'orchestrator_route',
    description: 'Route candidates, one item each by the card\'s trigger_id, in one call: accept an explicit request as a new ticket, attach a trigger to an existing ticket, stop a ticket on a person\'s stop message, or ignore a candidate that needs no ticket or stop, as dispatch says. Items run in order and each is answered on its own; a refused item leaves the others. An inferred candidate may be ignored here; accepting one goes through orchestrator_eval_decide.',
    schema: z.object({ decisions: z.array(RouteItemSchema).min(1).max(20) }).strict(),
    execute: async ({ decisions }, signal) => {
      const decided = new Map<string, string>()
      const routeItem = async (item: RouteItem) => {
        const head = { trigger_id: item.trigger_id, kind: item.kind }
        const problem = invalid(item)
        if (problem) return { ...head, refused: problem }
        try {
          const trigger = host.store.triggers.get(item.trigger_id)
          if (trigger?.individuallyRouted && trigger.meta.sessionId !== agent.id) return { ...head, refused: 'This message belongs to another Router conversation.' }
          if (item.kind === 'accept' && item.workspace_path != null) {
            if (!trigger?.individuallyRouted || !trigger.human) return { ...head, refused: 'A project path requires a human Router request.' }
            const disposition = host.store.triggers.disposition(trigger.id)
            // Let the Engine answer replays or refused triggers without changing the registry.
            if (!disposition?.routedTo && !disposition?.filtered) {
              signal.throwIfAborted()
              try {
                // The DSH registry validates the directory and serializes create-or-reuse by canonical path.
                const workspace = await host.context.workspaceRegistry.create(item.workspace_path)
                item = { ...item, workspace_id: workspace.id }
              } catch (error) {
                const reason = `Cannot use project directory "${item.workspace_path}": ${error instanceof Error ? error.message : String(error)}`
                // Finish this candidate so its assessment timer cannot redispatch the same failed request.
                host.engine.decide(trigger.id, { kind: 'ignore', reason })
                return { ...head, refused: reason }
              }
              signal.throwIfAborted()
              if (!isRouterSession(host.context, agent.session)) return { ...head, refused: 'The originating session is no longer a Superagent Router.' }
            }
          }
          const result = route(host, item, decided)
          if ('refused' in result) return { ...head, ...result }
          for (const id of result.triggerIds ?? []) if (!decided.has(id)) decided.set(id, item.trigger_id)
          const ticket = result.ticketId ? host.store.tickets.get(result.ticketId) : undefined
          return { ...head, ...(result.decision ? { decision: result.decision } : {}), reason: result.reason,
            ...(ticket ? { ticket: ticketCard(ticket) } : {}) }
        } catch (error) {
          if (error instanceof UserError) return { ...head, refused: error.message }
          host.context.logger.warn('dsh-superagent could not route trigger %s: %s', item.trigger_id, String(error))
          return { ...head, refused: `Not recorded: ${error instanceof Error ? error.message : String(error)}; retry this item` }
        }
      }
      const results = []
      for (const item of decisions) results.push(await routeItem(item))
      host.requestPass()
      return { results }
    },
  })
}

/** Split one human message into separately authorised, separately scoped tickets. */
function splitTool(host: MainToolsHost, agent: Agent): Tool {
  const part = z.object({
    excerpt: z.string().trim().min(1).max(12_000).describe('One exact contiguous quotation from the user message authorising this independent work item.'),
    title: z.string().trim().min(1).max(200),
    worktree_name: WorktreeNameSchema,
    workspace_id: z.string().trim().min(1).nullish().describe('Registered project ID for this item. Omit for the Router workspace.'),
    workspace_path: z.string().trim().min(1).nullish().describe('Absolute project directory explicitly named in this excerpt.'),
  }).strict()
  return tool({
    name: 'orchestrator_split',
    description: 'Create separate tickets for independent requests in ONE human message, especially requests for different projects. Call once with all items. Acknowledge the group once.',
    schema: z.object({ trigger_id: z.string(), acknowledgement: AcknowledgementSchema, items: z.array(part).min(2).max(12),
      shared_context: z.string().trim().max(4000).nullish().describe('Optional exact, separate quotation of an instruction that applies to every item.') }).strict(),
    execute: async (args, signal) => {
      const source = host.store.triggers.get(args.trigger_id)
      if (!source?.human || !source.individuallyRouted || source.parentTriggerId || source.meta.sessionId !== agent.id)
        throw new Error('Split requires a new human request from this Router conversation.')
      const prior = host.store.triggers.disposition(source.id)
      if (prior?.splitTickets) return { tickets: prior.splitTickets.flatMap(id => {
        const ticket = host.store.tickets.get(id)
        return ticket ? [ticketCard(ticket)] : []
      }), reused: true }
      if (prior?.routedTo) throw new UserError('alreadyRouted')
      const entries = []
      for (const item of args.items) {
        const normalize = (s: string) => process.platform === 'win32' ? s.toLowerCase().replaceAll('\\', '/') : s
        const text = normalize(item.excerpt)
        if (!source.text.includes(item.excerpt)) throw new Error('Quote the work item directly from the user message.')
        let workspaceId = item.workspace_id
        if (item.workspace_path) {
          if (!isAbsolute(item.workspace_path) || !text.includes(normalize(item.workspace_path)))
            throw new Error('The exact target directory must be named in the quoted work item.')
          signal.throwIfAborted()
          workspaceId = (await host.context.workspaceRegistry.create(item.workspace_path)).id
        } else if (workspaceId && workspaceId !== source.meta.workspaceId) {
          const workspace = host.context.workspaceRegistry.list().find(value => value.id === workspaceId)
          if (!workspace || ![workspace.path, basename(workspace.path), workspace.title].some(name => name && text.includes(normalize(name))))
            throw new Error('Select the registered project named in this work item.')
        }
        entries.push({ excerpt: item.excerpt, outcome: { kind: 'accept' as const, title: item.title, scope: item.excerpt,
          reason: { code: 'explicitRouted' }, name: item.worktree_name, ...workspaceId ? { workspaceId } : {} } })
      }
      signal.throwIfAborted()
      if (!isRouterSession(host.context, agent.session)) throw new Error('The originating session is no longer a Superagent Router.')
      const tickets = host.engine.split(source.id, entries, args.acknowledgement, args.shared_context ?? '')
      host.requestPass()
      return { tickets: tickets.map(ticketCard) }
    },
  })
}

/** Builds a Router Session's tools; `agent` scopes resource reads to that Session. */
export function mainTools(host: MainToolsHost, agent: Agent): Tool[] {
  const resources: MainResourceHost = { ...host.resources, sessions: host.sessions }
  return [
    readTool('Read one page of a resource the resource parameter lists, such as the ticket list or a ticket. Follow next_offset, and next_resource where a page names one.',
      false, (resource, offset, limit, signal) => readResource(resources, resource, offset, limit, undefined, signal, agent.id)),
    routeTool(host, agent),
    splitTool(host, agent),
    tool({
      name: 'orchestrator_ticket_retry',
      description: 'Start a new assignment on an explicit human request to retry a ticket whose worker reported failed or blocked, or whose input was not delivered; the stalled one ends.',
      schema: z.object({ ticket_id: z.string() }).strict(),
      execute: async args => routed(host, { reason: 'Started a new assignment', ticketId: host.engine.retryTicket(args.ticket_id).id }),
    }),
    tool({
      name: 'orchestrator_ticket_request_status',
      description: 'Ask the worker of an idle ticket, one whose turn ended without a report, for a status report; for other tickets it sends nothing and returns the card.',
      schema: z.object({ ticket_id: z.string() }).strict(),
      execute: async args => {
        const reason = host.engine.requestStatus(args.ticket_id) ? 'Asked the worker for a status report' : 'The worker is not waiting; nothing was sent'
        return routed(host, { reason, ticketId: args.ticket_id })
      },
    }),
    tool({
      name: 'orchestrator_ticket_note',
      description: 'Tell a ticket\'s worker a fact from other work, such as what another ticket found; it grants no authority.',
      schema: z.object({
        ticket_id: z.string(),
        text: z.string().trim().min(1).refine(text => wordCount(text) <= IM_WORDS, `At most ${IM_WORDS} words`),
      }).strict(),
      execute: async args => {
        host.engine.note(args.ticket_id, args.text)
        return routed(host, { reason: 'Noted for the worker', ticketId: args.ticket_id })
      },
    }),
    tool({
      name: 'orchestrator_trigger_requeue',
      description: 'Queue a trigger for a fresh assessment; a follow-up that reached a ticket comes back only from its worker.',
      schema: z.object({ trigger_id: z.string() }).strict(),
      execute: async args => {
        const trigger = host.store.triggers.get(args.trigger_id)
        const owners = trigger ? followupOwners(trigger, host.store) : []
        if (owners.length) throw new UserError('workerDecides', { tickets: owners.join(', ') })
        const queued = host.quietly(() => host.engine.reevaluate(args.trigger_id))
        host.requestPass()
        return { queued }
      },
    }),
    tool({
      name: 'orchestrator_eval',
      description: 'Load a proactive candidate\'s window and its thread\'s tickets; repeated calls reuse them.',
      schema: z.object({ trigger_id: z.string() }).strict(),
      execute: async (args, signal) => host.assessor.context(args.trigger_id, signal),
    }),
    tool({
      name: 'orchestrator_eval_read',
      description: 'Read more of a candidate\'s context, always with its trigger_id: a message or stub whole by message_id, an image by image_id, the root, the parent, or a thread page by cursor.',
      schema: EvalReadSchema,
      execute: async (read, signal) => host.assessor.read(agent, read, signal),
    }),
    tool({
      name: 'orchestrator_eval_decide',
      description: 'Record the decision of an assessment, as admission describes it, after orchestrator_eval with the same trigger_id.',
      schema: z.object({ trigger_id: z.string().min(1), ...AssessmentSchema.shape }).strict(),
      execute: async ({ trigger_id, ...result }, signal) => {
        const decided = await host.assessor.decide(trigger_id, AssessmentSchema.parse(result), signal)
        return routed(host, { decision: decided.state as DecisionKind, reason: decided.reason, ticketId: decided.ticket_id })
      },
    }),
    tool({
      name: 'orchestrator_reply',
      description: `Record an answer, a ready result, or attention requiring human action. For a Router result, finish other work first and pass the entire user-facing message in text. The host publishes it and ends the turn. For other replies include the exact text as a separate paragraph. Result needs a ticket in person/review after a ready report, a completed or merged one, or a dropped one whose rule asks for a closing message. Reply limit: ${IM_WORDS} words.`,
      schema: z.object({
        trigger_id: z.string().optional().describe('The original human question, for an answer only.'),
        ticket_id: z.string().optional(),
        purpose: z.enum(['answer', 'result', 'attention']),
        human_action: z.string().trim().min(1).optional().describe('Required for attention: the ticket\'s current attention question.'),
        text: z.string().min(1).max(20000),
      }).strict(),
      execute: async (args, _signal, concludeTurn) => {
        const reply = host.engine.reply({ purpose: args.purpose, text: args.text, ...(args.trigger_id ? { triggerId: args.trigger_id } : {}),
          ...(args.ticket_id ? { ticketId: args.ticket_id } : {}), ...(args.human_action ? { question: args.human_action } : {}) })
        await host.sendReplies(reply.id)
        const receipt = host.store.receipts.get(reply.id)
        // A second model step could paraphrase the receipt before the Outbox publishes its canonical text.
        if (args.purpose === 'result' && routerSessionOfChannel(receipt?.channel)) concludeTurn?.()
        return { status: receipt?.status ?? reply.status }
      },
    }),
    tool({
      name: 'orchestrator_thread_unsubscribe',
      description: 'Drop every ticket subscription on a thread. Later messages there no longer reach those tickets as context; a new positive decision can subscribe it again.',
      schema: z.object({ thread: z.string().describe('Thread key, for example dsh:<session>') }).strict(),
      execute: async args => {
        return { removed: host.quietly(() => host.engine.unsubscribe(args.thread)), thread: args.thread }
      },
    }),
  ]
}
