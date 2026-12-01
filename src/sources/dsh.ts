/** Built-in DSH Router conversation source kind, session resolution helpers, and pre-step intake hook. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { freezeMessage, type MessageId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { key, threadKey, type Candidate, type ChannelRef, type OutboundMessage, type ReceiveResult, type Ticket, type Trigger } from '../core/index.ts'
import { ticketOfSession } from '../executor/dsh.ts'
import { AllowedSchema } from '../policy.ts'
import type { Store } from '../app/store.ts'
import { health, type SourceContext, type ThreadDescription } from './host.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'dsh'
export const ROUTER_PRESET = 'dsh-superagent-router'

const DshConfigSchema = z.object({}).strict()
export type DshConfig = z.infer<typeof DshConfigSchema>

export const dshTriggerId = (messageId: string): string => key(SOURCE, messageId)
export const dshThreadId = (sessionId: string): string => sessionId
export const dshThreadKey = (sessionId: string): string => `${SOURCE}:${sessionId}`
export const dshChannel = (sessionId: string): ChannelRef => ({
  source: SOURCE,
  thread: dshThreadKey(sessionId),
  address: { sessionId },
})

/** Extracts the DSH Router session ID from a channel reference when it targets a DSH conversation. */
export function routerSessionOfChannel(channel: ChannelRef | undefined): string | undefined {
  const id = channel?.source === SOURCE ? channel.address.sessionId : undefined
  return typeof id === 'string' && id ? id : undefined
}

/** Extracts the DSH Router session ID from a `dsh:<sessionId>` thread key. */
export function routerSessionOfThread(thread: string | undefined): string | undefined {
  return thread?.startsWith(`${SOURCE}:`) ? thread.slice(SOURCE.length + 1) || undefined : undefined
}

/** Resolves the originating DSH Router session ID for a stored trigger. */
export function routerSessionOfTrigger(store: Pick<Store, 'triggers'>, triggerId: string | undefined): string | undefined {
  if (!triggerId) return undefined
  const trigger = store.triggers.get(triggerId)
  if (!trigger) return undefined
  const metaSession = typeof trigger.meta.sessionId === 'string' && trigger.meta.sessionId ? trigger.meta.sessionId : undefined
  return metaSession ?? routerSessionOfChannel(trigger.channel) ?? routerSessionOfThread(trigger.threads[0] ? threadKey(trigger.threads[0]) : undefined)
}

/** Resolves the DSH Router session ID responsible for `ticket` (preferring `preferredTriggerId` when provided). */
export function routerSessionOfTicket(store: Pick<Store, 'triggers'>, ticket: Ticket | undefined, preferredTriggerId?: string): string | undefined {
  if (!ticket) return undefined
  return routerSessionOfTrigger(store, preferredTriggerId)
    ?? routerSessionOfTrigger(store, ticket.origin.triggerId)
    ?? routerSessionOfChannel(ticket.channels[0])
}

/** Builds a DSH Trigger from one human message sent in a Superagent Router Session. */
export function dshTrigger(input: {
  sessionId: string; messageId: string; actorId?: string; text: string; at: string
  workspaceId?: string; workspacePath?: string
}): Trigger {
  const actorId = input.actorId?.trim() || 'local'
  return {
    id: dshTriggerId(input.messageId),
    source: SOURCE,
    threads: [{ source: SOURCE, id: dshThreadId(input.sessionId) }],
    actor: { source: SOURCE, id: actorId },
    human: true,
    addressed: 'direct',
    text: input.text,
    at: input.at,
    channel: dshChannel(input.sessionId),
    meta: {
      sessionId: input.sessionId,
      messageId: input.messageId,
      workspaceId: input.workspaceId ?? '',
      workspacePath: input.workspacePath ?? '',
    },
  }
}

function textOf(message: Pick<UserMessage, 'content'>): string {
  return message.content
    .map(block => block.type === 'text' ? block.text : `[${block.type}]`)
    .join('')
    .trim()
}

function actorIdOf(message: UserMessage): string {
  const source = message.source as { kind: string; principal?: { id?: unknown } }
  return typeof source.principal?.id === 'string' && source.principal.id.trim() ? source.principal.id.trim() : 'local'
}

interface AgentPresetsLike {
  presetForSession?(session: Session): string | null | undefined
}

/** Resolves the active agent preset of a Session via the preset service, projections, event log, or header. */
export function currentPreset(ctx: Context, session: Session): string | undefined {
  try {
    const presets = ctx.get('agentPresets') as AgentPresetsLike | undefined
    const selected = presets?.presetForSession?.(session)
    if (selected) return selected
    const projections = ctx.get('sessionProjections') as { stateOf?: (target: Session, key: string) => unknown } | undefined
    const projected = projections?.stateOf?.(session, 'agentPreset')
    if (typeof projected === 'string' && projected) return projected
  } catch { /* fall back to session log and header */ }
  if (typeof session.seq === 'number' && typeof session.eventAt === 'function') {
    for (let seq = session.seq - 1; seq >= 0; seq--) {
      const event = session.eventAt(seq as never) as { type: string; data?: { agentPreset?: string } } | undefined
      if (event?.type === 'agent-preset/selected' && typeof event.data?.agentPreset === 'string') return event.data.agentPreset
    }
  }
  return session.header?.agentPreset
}

/** Whether `session` is a user-facing Superagent Router session (running `ROUTER_PRESET` and not a `worker-*` session). */
export function isRouterSession(ctx: Context, session: Session): boolean {
  return ticketOfSession(session.id) === undefined && currentPreset(ctx, session) === ROUTER_PRESET
}

/**
 * Verifies that the target DSH Router Session still exists and is not archived so Outbox receipts settle accurately.
 * Because the Router LLM runs directly in `sessionId` and writes assistant replies in-turn, no duplicate synthetic turn is injected.
 */
export async function verifyDshChannel(ctx: Context, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const sessionId = message.channel.address.sessionId as SessionId | undefined
  if (!sessionId) return 'gone'
  if (ctx.workspaceRegistry.archivedSessionIds?.includes(sessionId)) return 'gone'
  if (ctx.sessions?.get(sessionId) || ctx.agents?.get(sessionId)) return 'sent'
  try {
    await using handle = await ctx.sessionPersistence.open(sessionId, 'read')
    await handle.read(0, 1)
    return 'sent'
  } catch (error) {
    if (error instanceof SessionPersistenceNotFoundError || (error instanceof Error && error.name === 'SessionPersistenceNotFoundError')) return 'gone'
    throw error
  }
}

export const dshKind: SourceKind<DshConfig> = {
  kind: SOURCE,
  title: { zh: 'Router 对话', en: 'Router Chat' },
  description: {
    zh: '在 DSH 对话中选择 Superagent Router 预设直接发起任务与跟进。',
    en: 'Start tasks and follow-ups directly in DSH conversations using the Superagent Router preset.',
  },
  schema: DshConfigSchema,
  fields: [],
  health: [SOURCE],
  scope: () => ({ listened: true, observed: false, row: 'direct' }),
  channel: {
    send: async () => 'gone',
    link: () => ({ url: '', label: { zh: 'Router 对话', en: 'Router Chat' } }),
  },
  find: query => ({
    threads: [...new Set([...query.matchAll(/\bdsh:([^\s"'`,;)\]]+)/g)].map(match => match[0]))],
    terms: [],
  }),
  policy: {
    unnamed: { person: { zh: 'DSH 用户', en: 'DSH user' }, bot: { zh: 'DSH 自动消息', en: 'DSH automated sender' } },
    schema: z.object({
      allowed: z.array(AllowedSchema)
        .refine(users => new Set(users.map(user => user.id.toLowerCase())).size === users.length, 'Duplicate sender IDs')
        .default([{ id: 'local', name: 'Local' }]),
    }).strict(),
    fields: [],
    explicit: {
      zh: '在 Superagent Router 会话中发送的消息始终作为明确请求路由。',
      en: 'Messages sent in Superagent Router conversations are routed as explicit requests.',
    },
    rows: () => [{
      id: 'direct',
      label: { zh: 'Router 对话', en: 'Router Chat' },
      note: { zh: '使用 Superagent Router 预设的会话', en: 'Conversations using the Superagent Router preset' },
      cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false },
    }],
  },
  environment: {
    variables: [
      {
        key: 'DSH_SUPERAGENT_DSH_WORKSPACE',
        description: {
          zh: '发起工单的 Router 对话所在工作区路径；未知时为空',
          en: 'Workspace directory of the Router conversation that started the ticket; empty when unset',
        },
      },
    ],
    values: ({ trigger }) => ({
      DSH_SUPERAGENT_DSH_WORKSPACE: trigger?.source === SOURCE ? String(trigger.meta.workspacePath ?? '') : '',
    }),
  },
}

/** Creates a live DSH SourceKind whose Channel settles receipts against `ctx`. */
export function createDshKind(ctx: Context): SourceKind<DshConfig> {
  return {
    ...dshKind,
    channel: {
      ...dshKind.channel!,
      send: (_host, message) => verifyDshChannel(ctx, message),
    },
  }
}

export interface RouterIntakeDeps {
  readonly source: SourceContext
  decorate(agent: Agent): void
  quietly<T>(run: () => T): T
  receive(trigger: Trigger): ReceiveResult
  evaluateDue(): void
  candidate(triggerId: string): Candidate | undefined
  candidateDelivered(evalId: string): void
  cancelAssessment(evalId: string): void
  candidateCard(candidate: Candidate): Promise<Record<string, unknown>>
  followupNotice(triggerId: string): { id: string; text: string } | undefined
  promptedId(requestId: string): MessageId
  describeThread(key: string, description: ThreadDescription): void
  requestPass(): void
}

/**
 * Installs pre-step hooks on `Superagent Router` sessions so human messages are recorded as Triggers and enriched with
 * their candidate card or follow-up notice in the same turn, allowing the Router Agent to route immediately in-place.
 */
export function installDshRouterIntake(ctx: Context, deps: RouterIntakeDeps): () => void {
  const disposers: (() => void)[] = []
  disposers.push(ctx.on('agent/pre-step', async (packet, next) => {
    const { agent, signal } = packet
    if (!isRouterSession(ctx, agent.session)) return next()
    deps.decorate(agent)
    const entered = await next()
    if (entered.kind !== 'enter') return entered
    if (signal.aborted) return { kind: 'reject' }

    const session = agent.session
    const extra: UserMessage[] = []
    let touched = false
    for (const message of entered.messages) {
      if (message.source.kind !== 'user') continue
      const text = textOf(message)
      if (!text) continue
      const workspace = ctx.workspaceRegistry?.list?.().find(item => item.sessionIds.includes(session.id))
      const trigger = dshTrigger({
        sessionId: session.id,
        messageId: message.id,
        actorId: actorIdOf(message),
        text,
        at: new Date().toISOString(),
        ...(workspace ? { workspaceId: workspace.id } : {}),
        ...(session.header?.cwd ? { workspacePath: session.header.cwd } : {}),
      })
      deps.quietly(() => {
        deps.receive(trigger)
        deps.describeThread(dshThreadKey(session.id), { facts: { session: { value: session.id } } })
        deps.evaluateDue()
      })
      touched = true
      const candidate = deps.candidate(trigger.id)
      if (candidate) {
        const card = JSON.stringify({ kind: 'candidate', ...await deps.candidateCard(candidate) })
        deps.candidateDelivered(candidate.evalId)
        deps.cancelAssessment(candidate.evalId)
        extra.push(freezeMessage({
          id: deps.promptedId(`candidate:${candidate.evalId}`),
          role: 'user',
          content: [{ type: 'text', text: card }],
          source: { kind: 'dsh-superagent', form: 'notice', summary: `Candidate ${trigger.id.slice(0, 8)}` },
        }))
        continue
      }
      const followup = deps.followupNotice(trigger.id)
      if (followup) {
        extra.push(freezeMessage({
          id: deps.promptedId(followup.id),
          role: 'user',
          content: [{ type: 'text', text: followup.text }],
          source: { kind: 'dsh-superagent', form: 'notice', summary: `Follow-up ${trigger.id.slice(0, 8)}` },
        }))
      }
    }
    if (touched) deps.requestPass()
    return extra.length ? { ...entered, messages: [...entered.messages, ...extra] } : entered
  }, { prepend: true }))

  let lastHealth = ''
  const reportHealth = () => {
    const next = !deps.source.configured()
      ? health('paused', 'setupPending')
      : { state: 'ready' as const, detail: 'Listening for Superagent Router sessions' }
    const signature = `${next.state}:${next.code ?? next.detail}`
    if (signature === lastHealth) return
    lastHealth = signature
    deps.source.report(SOURCE, { ...next, at: new Date().toISOString() })
  }
  let active = true
  let timer: ReturnType<typeof setInterval> | undefined
  void deps.source.ready.then(() => {
    if (!active) return
    reportHealth()
    timer = setInterval(reportHealth, 2000)
    timer.unref?.()
  })

  return () => {
    active = false
    if (timer) clearInterval(timer)
    for (const dispose of disposers.reverse()) dispose()
  }
}
