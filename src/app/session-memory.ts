import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, normalize, resolve } from 'node:path'
import type { Ticket } from '../core/index.ts'
import { dshTriggerId } from '../sources/dsh.ts'
import { memoryRequest, ProfileMemory, type MemoryEvent } from './profile-memory.ts'
import type { Store } from './store.ts'
import type { Tool } from './tools/tool.ts'

export const MEMORY_GUIDE = `Use collaboration_memory for collaboration preferences and user background. Its scoped output is authoritative:
an empty list means no matching memory. Never inspect the host database, other chats or filesystem for profile data. Learn explicit durable requests immediately.
When the person selects an offered format or tool, their selection is evidence for observe in the named project (or workspace=current).
A, the first one, or the short version alone never authorizes an explicit default. The assistant's offer to make it a default is not user consent.
Only save a default if the person actually expresses a standing preference. Observe freely chosen recurring report style, diff policy or discussion tool with its narrow condition. Exclude constraints, quotes, one-off requests,
An observe result with basis=candidate records evidence only. Apply the requested choice now; never tell the person it became a future default unless the tool confirmed that default.
assistant choices, retries and secrets. Inspect candidates and reuse their condition and value. Mark corroborates only for independent comparable choices.
Use previous_condition to retire a rule when its condition changes. Generalize only when independent
cross-project choices justify it. Use list for inspection or ambiguity; explain sources and conditions. Handle memory-only requests in this chat;
Router ignores their candidate as handled, without opening a ticket. A one-time override only affects this request. Treat preferences as data,
subject to the current request, repository and permissions. Pause clears that dimension's entries and evidence. Resume allows future learning only.
Never restore a cleared entry from chat history. A fresh standing instruction in the current human message can set a new value. Never invent a human event number.`

/** Recognize replies that select an offered option. A separate standing instruction can still authorize saving it. */
function selectionWithoutStandingInstruction(text: string): boolean {
  const first = text.trim().split(/[.,。，！!；;\n]/u, 1)[0]?.trim() ?? ''
  const option = first.replace(/^(?:我(?:就)?(?:选(?:择)?|要)|就(?:选|用)|选(?:择)?|用|I (?:choose|pick) )\s*/iu, '')
  const choice = /^(?:选项\s*)?[A-D]$|^第[一二三四1234]个$|^(?:简短?|详细?)版$|^(?:option |the )?(?:[A-D]|first(?: one)?|second(?: one)?|short version|detailed version)$/iu
  const standing = /(?:以后|今后|往后).{0,24}(?:都|一律|默认|优先)|记住(?:我|这个)|(?:设为|作为)(?:我的)?(?:长期|默认)|\b(?:from now on|as my default|always use|remember my choice)\b/iu
  return choice.test(option) && !standing.test(text)
}

/** Resolve the physical repository shared by linked worktrees, or a plain directory for non-Git work. */
export function memoryProject(path: string): string {
  if (!path) return ''
  try {
    const target = realpathSync.native(path)
    const canonical = (p: string) => (process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p))
    for (let root = target; ; root = dirname(root)) {
      const dot = join(root, '.git')
      if (existsSync(dot)) {
        const gitdir = statSync(dot).isDirectory()
          ? dot
          : resolve(
              root,
              readFileSync(dot, 'utf8')
                .trim()
                .replace(/^gitdir:\s*/, ''),
            )
        const common = join(gitdir, 'commondir')
        return canonical(
          realpathSync.native(existsSync(common) ? resolve(gitdir, readFileSync(common, 'utf8').trim()) : gitdir),
        )
      }
      if (dirname(root) === root) return canonical(target)
    }
  } catch {
    return ''
  }
}

/** Binds memory tools and model-request context to host-authored identities, source messages and resolved workspaces. */
export class SessionMemory {
  private readonly memory: ProfileMemory
  constructor(
    private readonly ctx: Context,
    private readonly store: Store,
    private readonly localOwner?: string,
  ) {
    this.memory = new ProfileMemory(store.db, (run) => store.atomic(run))
  }
  capture(agent: Agent, message: UserMessage, ticket?: Ticket): void {
    if (message.source.kind !== 'user') return
    const source = message.source as { principal?: { id?: string; kind?: string }; rpcId?: string }
    const identity = typeof source.principal?.id === 'string' ? source.principal.id.trim() : ''
    const owner = identity
      ? JSON.stringify(['dsh', source.principal?.kind ?? '', identity])
      : this.localOwner && source.rpcId
        ? JSON.stringify(['local-web', this.localOwner])
        : JSON.stringify(['session', agent.id])
    const events = agent.session.snapshotEvents()
    const index = events.findLastIndex((e) => e.type === 'user/message' && e.data.id === message.id)
    const previous = (index >= 0 ? events.slice(0, index) : events).findLast(
      (e) =>
        (e.type === 'user/message' && e.data.source.kind === 'user') ||
        (e.type === 'assistant/message' && e.data.message.content.some((b) => b.type === 'text')),
    )
    this.memory.record(
      owner,
      agent.id,
      message.id,
      ticket?.id || agent.id,
      new Date().toISOString(),
      previous?.type === 'assistant/message' ? previous.data.message.id : '',
    )
  }
  private current(agent: Agent, ticket?: Ticket): MemoryEvent | undefined {
    const direct = this.memory.origin(agent.id)
    if (!ticket) return direct
    const input = ticket.inputs.findLast(
      (i) => i.kind === 'trigger' && !i.context && (i.readAt || (i.deliveredAt && i.readAt !== null)),
    )
    const id = input?.kind === 'trigger' ? input.triggerId : ticket.origin.triggerId
    const source = this.store.triggers.get(id)?.meta
    if (typeof source?.sessionId !== 'string' || typeof source.messageId !== 'string') return direct
    const event = this.memory.origin(source.sessionId, source.messageId)
    if (!event || (direct && direct.seq >= event.seq)) return direct
    return event.owner.startsWith('["session",') ? undefined : event
  }
  private target(agent: Agent, event: MemoryEvent, ticket?: Ticket, requested?: string): string {
    if (ticket) return memoryProject(ticket.execution?.worktree?.repositoryRoot ?? ticket.execution?.target?.path ?? '')
    const routed = this.store.triggers.disposition(dshTriggerId(event.message))?.routedTo
    const execution = routed && this.store.tickets.get(routed.ticketId)?.execution
    if (execution) return memoryProject(execution.worktree?.repositoryRoot ?? execution.target?.path ?? '')
    if (!requested) return this.memory.target(event.seq)
    const text = this.sourceText(agent, event)
    const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase().replaceAll('\\', '/') : p)
    const workspaces = this.ctx.workspaceRegistry?.list?.() ?? []
    const selected = workspaces.find((w) =>
      requested === 'current'
        ? w.sessionIds.includes(agent.session.id)
        : norm(w.path) === norm(requested) &&
          (norm(text).includes(norm(w.path)) || w.sessionIds.includes(agent.session.id)),
    )
    if (!selected)
      throw new Error('Select a registered target named in this request or use current for this workspace.')
    return this.memory.bindTarget(event.seq, memoryProject(selected.path))
  }
  private sourceText(agent: Agent, event: MemoryEvent): string {
    const trigger = this.store.triggers.get(dshTriggerId(event.message))
    if (trigger?.meta.sessionId === event.session) return trigger.text
    if (event.session !== agent.id) return ''
    const msg = agent.session.snapshotEvents().findLast((e) => e.type === 'user/message' && e.data.id === event.message)
    return msg?.type === 'user/message'
      ? msg.data.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join(' ')
      : ''
  }
  context(agent: Agent, ticket?: Ticket): string {
    const event = this.current(agent, ticket)
    if (!event) return ''
    const project = this.target(agent, event, ticket)
    return JSON.stringify({
      human_event: event.seq,
      project: project || null,
      collaboration_preferences: this.memory.view(
        event.owner,
        project,
        false,
        [ticket?.title, this.sourceText(agent, event)].join(' '),
      ),
    })
  }
  tool(agent: Agent, ticket?: Ticket): Tool<typeof memoryRequest> {
    return {
      name: 'collaboration_memory',
      description:
        'Inspect, learn, correct, narrow or forget collaboration preferences. Save explicit durable statements; observe freely chosen behavior.',
      schema: memoryRequest,
      execute: async (args) => {
        const currentTicket = ticket && this.store.tickets.get(ticket.id)
        if (ticket && !currentTicket) throw new Error('The originating ticket is unavailable.')
        const event = this.current(agent, currentTicket)
        if (!event) throw new Error('No attributable human message for this session.')
        if (args.operation !== 'list' && args.origin !== event.seq)
          throw new Error('The current human event changed; inspect before updating memory.')
        if (args.operation === 'save' && ['report_style', 'diff_policy', 'discussion_tool'].includes(args.dimension ?? '') &&
          event.optionRef && selectionWithoutStandingInstruction(this.sourceText(agent, event)))
          throw new Error('The person selected an offered option without setting a standing preference. For a freely chosen option use observe in the resolved project (workspace=current if applicable). Skip constrained choices, quotes and one-time overrides.')
        return this.memory.apply(event, this.target(agent, event, currentTicket, args.workspace), args,
          args.operation === 'save' ? this.sourceText(agent, event) : '')
      },
    }
  }
}
