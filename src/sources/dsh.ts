/** DSH internal conversation Source kind, channel adapter, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { key, type ChannelRef, type OutboundMessage, type Trigger } from '../core/index.ts'
import { AllowedSchema } from '../policy.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'dsh'
export const CHAT_PRESET = 'dsh-superagent-chat'
export const CHANNEL_SOURCE_KIND = 'dsh-superagent-channel'
export const CHANNEL_INBOX_PREFIX = 'dsh-channel:'

const CHANNEL_MODEL = { provider: 'dsh-superagent', model: 'channel' } as const
const DshConfigSchema = z.object({}).strict()
export type DshConfig = z.infer<typeof DshConfigSchema>

export const dshTriggerId = (messageId: string): string => key(SOURCE, messageId)
export const dshThreadId = (sessionId: string): string => sessionId
export const dshThreadKey = (sessionId: string): string => `${SOURCE}:${sessionId}`
export const dshChannelInboxId = (outboundId: string): MessageId => `${CHANNEL_INBOX_PREFIX}${outboundId}` as MessageId
export const dshAssistantMessageId = (outboundId: string): MessageId => `sa-out-${key(outboundId)}` as MessageId
export const dshChannel = (sessionId: string): ChannelRef => ({
  source: SOURCE,
  thread: dshThreadKey(sessionId),
  address: { sessionId },
})

/** Extracts the Outbox message ID from a channel follow-up inbox message, or undefined for ordinary messages. */
export function outboundIdOf(message: Pick<UserMessage, 'id'>): string | undefined {
  return message.id.startsWith(CHANNEL_INBOX_PREFIX) ? message.id.slice(CHANNEL_INBOX_PREFIX.length) : undefined
}

/** Builds a DSH Source Trigger from one user message in a Superagent Chat Session. */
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
  presetForSession?(session: Session): string | undefined
}

/** Resolves the active agent preset of a live Session via the preset service, its event log, or its header. */
export function currentPreset(ctx: Context, session: Session): string | undefined {
  const presets = ctx.get('agentPresets') as AgentPresetsLike | undefined
  try {
    const selected = presets?.presetForSession?.(session)
    if (selected) return selected
  } catch { /* fall back to session log and header */ }
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq as never) as { type: string; data?: { agentPreset?: string } } | undefined
    if (event?.type === 'agent-preset/selected' && typeof event.data?.agentPreset === 'string') return event.data.agentPreset
  }
  return session.header.agentPreset
}

/** Checks whether the live Session log already contains the assistant reply for `outboundId`. */
export function hasReplyInSession(session: Session, outboundId: string): boolean {
  const target = dshAssistantMessageId(outboundId)
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq as never)
    if (event?.type === 'assistant/message' && event.data.message.id === target) return true
  }
  return false
}

async function hasReplyInPersistence(ctx: Context, sessionId: SessionId, outboundId: string): Promise<'sent' | 'missing' | 'gone'> {
  const target = dshAssistantMessageId(outboundId)
  try {
    await using handle = await ctx.sessionPersistence.open(sessionId, 'read')
    let offset = 0
    for (;;) {
      const page = await handle.read(offset, 500)
      for (const event of page.events) {
        if (event.type === 'assistant/message' && event.data.message.id === target) return 'sent'
      }
      if (page.events.length < 500) return 'missing'
      offset += page.events.length
    }
  } catch (error) {
    if (error instanceof SessionPersistenceNotFoundError) return 'gone'
    throw error
  }
}

/**
 * Delivers one Outbox reply idempotently to a DSH Superagent Chat Session via `agent.followup`.
 * Returns `'gone'` when the target Session is archived or deleted, `'sent'` once the reply is committed,
 * and throws on transient delivery failures so the Outbox retries.
 */
export async function sendDshReply(ctx: Context, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const sessionId = message.channel.address.sessionId as SessionId | undefined
  if (!sessionId) return 'gone'
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return 'gone'

  const live = ctx.sessions.get(sessionId)
  if (live) {
    if (hasReplyInSession(live, message.id)) return 'sent'
  } else {
    const persisted = await hasReplyInPersistence(ctx, sessionId, message.id)
    if (persisted !== 'missing') return persisted
  }

  const resolved = await ctx.sessionController.resolveAgent(sessionId)
  if ('error' in resolved) {
    if (resolved.error.code === 'session/not-found') return 'gone'
    throw resolved.error
  }
  const { agent } = resolved
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return 'gone'
  if (hasReplyInSession(agent.session, message.id)) return 'sent'

  if (!agent.model.current()) agent.model.select(CHANNEL_MODEL)
  const inboxId = dshChannelInboxId(message.id)
  const queued = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(item => item.id === inboxId)
  if (!queued) {
    agent.followup({
      id: inboxId,
      role: 'user',
      content: [{ type: 'text', text: message.text }],
      // Format-v4 compatibility verified by strict cold-parse test in tests/dsh-source.spec.ts.
      source: { kind: CHANNEL_SOURCE_KIND } as never,
    })
  }
  await agent.whenIdle()
  if (hasReplyInSession(agent.session, message.id)) return 'sent'
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return 'gone'
  throw new Error(`DSH channel reply ${message.id} was not written to session ${sessionId}`)
}

export const dshKind: SourceKind<DshConfig> = {
  kind: SOURCE,
  title: { zh: 'DSH 对话', en: 'DSH Chat' },
  description: {
    zh: '接收 DSH 内由“Superagent 对话”预设发起的会话消息，并将确认与结果以助手消息回复到原会话。',
    en: 'Receives messages from DSH conversations using the Superagent Chat preset and replies with assistant messages in the same conversation.',
  },
  schema: DshConfigSchema,
  fields: [],
  health: [SOURCE],
  scope: () => ({ listened: true, observed: false, row: 'direct' }),
  channel: {
    send: async () => 'gone',
    link: () => ({ url: '', label: { zh: 'DSH 对话', en: 'DSH Chat' } }),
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
    fields: [
      {
        key: 'allowed',
        type: 'rows',
        label: { zh: '能发起工作的 DSH 用户', en: 'DSH users who may originate work' },
        columns: [
          { key: 'id', type: 'text', label: { zh: '用户 ID', en: 'User ID' } },
          { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true },
        ],
      },
    ],
    explicit: {
      zh: '名单内的人在 Superagent 对话中发送的消息，总是明确的请求，不需要配置。',
      en: 'Messages from listed senders in Superagent Chat conversations are always explicit requests; that needs no setting.',
    },
    rows: () => [{
      id: 'direct',
      label: { zh: 'DSH 对话', en: 'DSH Chat' },
      note: { zh: '使用 Superagent 对话预设的会话', en: 'Conversations using the Superagent Chat preset' },
      cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false },
    }],
  },
  environment: {
    variables: [
      {
        key: 'DSH_SUPERAGENT_DSH_WORKSPACE',
        description: {
          zh: '发起工单的 DSH 对话所在工作区路径；工单不是从 DSH 对话来的时为空',
          en: 'Workspace directory of the DSH conversation that started the ticket; empty when the ticket did not start from a DSH conversation',
        },
      },
    ],
    values: ({ trigger }) => ({
      DSH_SUPERAGENT_DSH_WORKSPACE: trigger?.source === SOURCE ? String(trigger.meta.workspacePath ?? '') : '',
    }),
  },
}

/** Creates a live DSH SourceKind whose Channel sends replies through `ctx`. */
export function createDshKind(ctx: Context): SourceKind<DshConfig> {
  return {
    ...dshKind,
    channel: {
      ...dshKind.channel!,
      send: (_host, message) => sendDshReply(ctx, message),
    },
  }
}

/** Installs DSH Superagent Chat hooks on `ctx`, returning a disposer that tears down listeners and health checks. */
export function installDshSource(ctx: Context, source: SourceContext): () => void {
  const restricted = new WeakSet<Agent>()
  const mount = (agent: Agent) => {
    if (currentPreset(ctx, agent.session) !== CHAT_PRESET) return
    if (!restricted.has(agent)) {
      restricted.add(agent)
      agent.ctx.tools.restrict({ allow: [] })
    }
    // Ensure a model selection exists so agent-loop enters pre-step even when no default LLM model is configured.
    if (!agent.model.current()) agent.model.select(CHANNEL_MODEL)
  }

  const disposers: (() => void)[] = []
  disposers.push(ctx.on('agent/created', ({ agent }) => { mount(agent) }))
  disposers.push(ctx.on('session/event', (session, event) => {
    const data = event.data as { agentPreset?: string } | undefined
    if ((event.type as string) === 'agent-preset/selected' && data?.agentPreset === CHAT_PRESET) {
      const agent = ctx.agents.get(session.id)
      if (agent) mount(agent)
    }
  }))
  disposers.push(ctx.on('agent/pre-step', async (packet, next) => {
    const { agent, messages, turn, signal } = packet
    if (currentPreset(ctx, agent.session) !== CHAT_PRESET) return next()
    mount(agent)
    // Run downstream gates (e.g. ArchivedSessionGate) first so rejected turns never mutate the log or create Triggers.
    const entered = await next()
    if (entered.kind !== 'enter') return entered
    if (signal.aborted) return { kind: 'reject' }

    const session = agent.session
    let step = packet.step
    const triggers: Trigger[] = []
    for (const message of messages) {
      const outboundId = outboundIdOf(message)
      if (outboundId !== undefined) {
        if (hasReplyInSession(session, outboundId)) continue
        const replyText = textOf(message)
        session.append('step/start', { turn, step })
        session.append('assistant/message', {
          turn,
          step,
          message: {
            id: dshAssistantMessageId(outboundId),
            role: 'assistant',
            content: [{ type: 'text', text: replyText }],
            source: { kind: 'model', ...CHANNEL_MODEL },
          },
          stream: [{ type: 'text-chunks', time0: Date.now(), index: 0, dt: [0], texts: [replyText] }],
        }, { surfaceOp: 'append' })
        session.append('step/end', { turn, step })
        step++
        continue
      }
      if (message.source.kind === 'user') {
        session.append('user/message', message, { surfaceOp: 'append' })
        const text = textOf(message)
        if (text) {
          const workspace = ctx.workspaceRegistry.list().find(item => item.sessionIds.includes(session.id))
          triggers.push(dshTrigger({
            sessionId: session.id,
            messageId: message.id,
            actorId: actorIdOf(message),
            text,
            at: new Date().toISOString(),
            ...(workspace ? { workspaceId: workspace.id } : {}),
            ...(session.header.cwd ? { workspacePath: session.header.cwd } : {}),
          }))
        }
      }
    }
    await ctx.sessions.flush(session)
    for (const trigger of triggers) {
      await source.receive(trigger)
      source.threads.describe(dshThreadKey(session.id), {
        facts: { session: { value: session.id } },
      })
    }
    return { ...entered, messages: [] }
  }, { prepend: true }))

  for (const agent of ctx.agents.list()) mount(agent)

  let lastHealth = ''
  const reportHealth = () => {
    const next = !source.configured()
      ? health('paused', 'setupPending')
      : !source.config(SOURCE)
        ? health('paused', 'sourceOff')
        : { state: 'ready' as const, detail: 'Listening for DSH Superagent Chat sessions' }
    const signature = `${next.state}:${next.code ?? next.detail}`
    if (signature === lastHealth) return
    lastHealth = signature
    source.report(SOURCE, { ...next, at: new Date().toISOString() })
  }
  let active = true
  let timer: ReturnType<typeof setInterval> | undefined
  void source.ready.then(() => {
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

export const name = 'dsh-superagent-dsh'
export const inject = ['orchestrator', 'agents', 'sessions', 'sessionController', 'sessionPersistence', 'workspaceRegistry']
export function apply(ctx: Context): void {
  const kind = createDshKind(ctx)
  ctx.effect(() => ctx.orchestrator.sources.register(kind), 'dsh: source kind')
  ctx.effect(() => installDshSource(ctx, sourceContext(ctx.orchestrator, kind)), 'dsh: conversation hooks')
}
