import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import { memoryRequest, ProfileMemory } from './profile-memory.ts'
import { memoryProject } from './session-memory.ts'
import { dshTriggerId } from '../sources/dsh.ts'
import type { Store } from './store.ts'

/** An actionable memory-panel failure with its HTTP status. */
export class MemoryPanelError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
const target = z.string().min(1).max(256).nullable()
export const panelChange = memoryRequest
  .pick({ scope: true, dimension: true, condition: true })
  .required()
  .extend({
    workspaceId: target,
    scope: z.enum(['personal', 'project']),
    version: z.number().int().positive(),
    operation: z.enum(['correct', 'forget']),
    value: z.string().trim().min(1).max(320).optional(),
  })
  .strict()

/** The authenticated local browser shares the same configured owner and repository keys as chat. */
export class MemoryPanelStore {
  private readonly memory: ProfileMemory
  constructor(
    private readonly store: Store,
    private readonly ctx: Context,
    private readonly localOwner?: string,
  ) {
    this.memory = new ProfileMemory(store.db, (fn) => store.atomic(fn))
  }
  private access(id: string | null) {
    if (!this.localOwner)
      throw new MemoryPanelError(
        403,
        'Configure localMemoryOwner on a private single-user Web profile to manage shared memory.',
      )
    const owner = JSON.stringify(['local-web', this.localOwner])
    if (id === null) return { owner, project: '', path: null }
    const workspace = this.ctx.workspaceRegistry.list().find((w) => w.id === id)
    const project = workspace && memoryProject(workspace.path)
    if (!workspace || !project) throw new MemoryPanelError(404, 'Workspace is unavailable.')
    return { owner, project, path: workspace.path }
  }
  list(id: string | null) {
    const { owner, project, path } = this.access(id)
    return {
      project: path,
      entries: this.memory.managed(owner, project, true).map((s) => ({
        ...s,
        scope: s.scope === 'personal' ? ('personal' as const) : ('project' as const),
        sources: s.sources.map((e) => ({
          session: String(e.session),
          message: String(e.message),
          day: String(e.day),
          optionRef: String(e.optionRef),
        })),
      })),
    }
  }
  /** Resolve only the original message and optional preceding choices linked to a visible entry. */
  async evidence(id: string | null, session: string, message: string) {
    const { owner, project } = this.access(id)
    const source = this.store.db
      .prepare(
        `SELECT o.optionRef FROM memory_origin o
      JOIN memory_evidence e ON e.seq=o.seq AND e.owner=o.owner
      JOIN memory_slot s USING(owner,project,dimension,condition)
      WHERE o.session=? AND o.message=? AND o.owner=? AND e.project IN ('',?)
      AND s.state IN ('candidate','inferred','explicit') LIMIT 1`,
      )
      .get(session, message, owner, project)
    if (!source || session.startsWith('memory-panel:')) throw new MemoryPanelError(404, 'Evidence is unavailable.')
    const trigger = this.store.triggers.get(dshTriggerId(message))
    let excerpt = trigger?.meta.sessionId === session && trigger.human ? trigger.text.slice(0, 360) : ''
    let options = ''
    if (excerpt && !source.optionRef) return { excerpt, options }
    try {
      await using history = await this.ctx.sessionPersistence.open(session as SessionId, 'read')
      for (let from = 0; ; from += 256) {
        const { events } = await history.read(from, 256)
        for (const event of events) {
          if (event.type === 'user/message' && event.data.id === message && event.data.source.kind === 'user')
            excerpt = event.data.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join(' ')
              .slice(0, 360)
          if (event.type === 'assistant/message' && event.data.message.id === source.optionRef)
            options = event.data.message.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join(' ')
              .slice(0, 360)
        }
        if (events.length < 256 || (excerpt && (!source.optionRef || options))) break
      }
    } catch (error) {
      if (!(error instanceof Error && (error.name.includes('NotFound') || /not found|ENOENT/i.test(error.message))))
        throw error
    }
    return { excerpt, options }
  }
  change(input: z.infer<typeof panelChange>) {
    const { owner, project } = this.access(input.workspaceId)
    if (input.scope === 'project' && !project) throw new MemoryPanelError(400, 'Select a project first.')
    const scope = input.scope === 'personal' ? '' : project
    return this.store.atomic(() => {
      const current = this.store.db
        .prepare('SELECT seq,state FROM memory_slot WHERE owner=? AND project=? AND dimension=? AND condition=?')
        .get(owner, scope, input.dimension, input.condition)
      if (
        !current ||
        current.seq !== input.version ||
        !['candidate', 'explicit', 'inferred'].includes(String(current.state))
      ) {
        throw new MemoryPanelError(409, 'This memory changed. Refresh and review it before editing.')
      }
      const session = 'memory-panel:edit'
      const event = this.memory.record(owner, session, randomUUID(), 'panel', new Date().toISOString())
      const operation = input.operation === 'correct' ? 'save' : 'forget'
      const request = memoryRequest.parse({
        operation,
        scope: input.scope,
        dimension: input.dimension,
        condition: input.condition,
        value: input.value,
        origin: event.seq,
      })
      try {
        this.memory.apply(event, project, request, input.value)
      } catch (error) {
        throw new MemoryPanelError(400, error instanceof Error ? error.message : 'Invalid change.')
      }
      return { updated: true }
    })
  }
}
