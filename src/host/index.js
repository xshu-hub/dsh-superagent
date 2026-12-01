import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import lock from 'proper-lockfile'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { openDomain } from '../domain/index.js'
import { createWorkerRuntime } from '../worker/index.js'
import { createRouterRuntime } from '../router/index.js'
import { namespace } from '../remote/client.js'
import { createActivity } from '../activity.js'
import { createWorkbench, requireBrowser } from './workbench.js'
import { createResidentRouter } from './resident-router.js'

const replyUnavailable = () => new RemoteError('super-agent/router-reply-unavailable', 'No current question is available in its original Router conversation.', {})

export const workerDependencies = ['agents', 'agentPresets', 'agentDefaultModel', 'sessionPersistence', 'sessions', 'systemPrompt', 'tools', 'workspaceRegistry']

/** Strict-only RPC: no @Remote markers, so the Loader artifact must be ready. */
export default class SuperAgentService extends TypertRemoteService {
  static inject = ['profileContext', 'connection', ...workerDependencies]

  constructor(ctx) {
    super(ctx, namespace)
    this.activityProjection = createActivity(ctx, () => this.workbench.activitySources(), () => this.routerRecord()?.sessionId)
    const stateDir = join(ctx.profileContext.dir, 'super-agent-state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    let workbench
    let resident
    let compromised = false
    const release = lock.lockSync(stateDir, {
      stale: 30_000,
      onCompromised() {
        compromised = true
        ctx.logger.error('SuperAgent lost its state-directory lock. Pausing dispatch until the host restarts.')
        void workbench?.close().catch(() => {})
        void resident?.close().catch(() => {})
      },
    })
    let domain
    let worker
    let router
    try {
      domain = openDomain({ path: join(stateDir, 'workbench.sqlite') })
      this.routerRecord = () => domain.residentRouter()
      const anchorPath = join(stateDir, 'router-chat')
      mkdirSync(anchorPath, { recursive: true, mode: 0o700 })
      if (!lstatSync(anchorPath).isDirectory()) throw new Error('Invalid resident Router anchor directory')
      const routerAnchor = this.routerAnchor = realpathSync(anchorPath)
      worker = createWorkerRuntime(ctx)
      workbench = this.workbench = createWorkbench({
        domain, worker, workspaceRegistry: ctx.workspaceRegistry,
        deliverNotice: async (notice, binding, signal) => {
          if (notice.routerSessionId === this.routerRecord()?.sessionId && !ctx.agents.get(notice.routerSessionId)) {
            await resident.open({ reserve: false })
          }
          return router.deliverNotice(notice, binding, signal)
        },
        reportError: (what, error) => ctx.logger.error('%s (%s)', what, error?.code ?? 'internal'),
      })
      router = createRouterRuntime(ctx, { submit: workbench.create, answer: workbench.answer, wakeNotices: workbench.start,
        routerIdentity: () => this.routerRecord()?.sessionId, routerSealed: () => this.routerRecord()?.createdAt, routerAnchor })
      this.resident = resident = createResidentRouter(ctx, domain, routerAnchor, { ready: () => router.ready, onOpen: workbench.start })
      ctx.effect(() => async () => {
        try { await Promise.allSettled([workbench.close(), resident.close()]) } finally {
          try { await router.dispose() } finally {
            try { domain.close() } finally { if (!compromised) release() }
          }
        }
      }, 'SuperAgent runtimes and database')
      workbench.start()
    } catch (error) {
      void router?.dispose().catch(() => {})
      void worker?.dispose().catch(() => {})
      try { domain?.close() } finally { if (!compromised) release() }
      throw error
    }
  }

  list() {
    requireBrowser(this.ctx.connection, this.ctx.invocation)
    return this.workbench.list()
  }

  async openRouter() {
    requireBrowser(this.ctx.connection, this.ctx.invocation)
    // Check workbench availability before making any changes to the native Session.
    this.workbench.workspaces()
    const sessionId = await this.resident.open()
    const workspaces = this.ctx.workspaceRegistry.list().filter(workspace => workspace.path !== this.routerAnchor
      && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(workspace.id))
      .map(({ id, title }) => ({ id, label: title || id }))
    return { sessionId, workspaces }
  }

  async replyTarget({ ticketId }) {
    requireBrowser(this.ctx.connection, this.ctx.invocation)
    const target = await this.workbench.replyTarget(ticketId).catch(() => { throw replyUnavailable() })
    const id = target.routerSessionId
    if (this.ctx.workspaceRegistry.archivedSessionIds.includes(id)) throw replyUnavailable()
    const live = this.ctx.sessions.get(id)
    const header = live?.header ?? (await this.ctx.sessionPersistence.stat(id).catch(() => undefined))?.header
    if (header?.id !== id || header.createdAt !== target.routerOrigin.createdAt) throw replyUnavailable()
    const current = await this.workbench.replyTarget(ticketId).catch(() => { throw replyUnavailable() })
    if (current.routerSessionId !== id || current.question.id !== target.question.id || current.question.revision !== target.question.revision
      || this.ctx.workspaceRegistry.archivedSessionIds.includes(id)) throw replyUnavailable()
    return { sessionId: id, command: `SA-ANSWER ${ticketId} ${target.question.id} ${target.question.revision} -- ` }
  }

  activity() {
    requireBrowser(this.ctx.connection, this.ctx.invocation)
    return this.activityProjection()
  }
}
