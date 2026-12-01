import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

const fail = (reason, message) => new RemoteError(`super-agent/${reason}`, message, {})
const domainCodes = new Set([
  'domain/not-found', 'domain/invalid-input', 'domain/idempotency-conflict',
  'domain/version-conflict', 'domain/invalid-state', 'domain/stale-assignment',
])

export function requireBrowser(connection, invocation) {
  const peer = invocation?.peer
  if (!peer || peer !== connection.browserPeer || peer.principal.kind !== 'owner' || peer.signal.aborted) {
    throw fail('browser-only', 'Open SuperAgent in the authenticated DSH web workbench.')
  }
}

/** Business operations and durable-effect pump. The caller owns the domain and its directory lock. */
export function createWorkbench({ domain, workspaceRegistry, worker, deliverNotice, reportError = () => {}, retryMs = 50, maxRetryMs = 5_000, workspaceMs = 15_000 }) {
  let ended = false
  let shutdown
  let scheduled = false
  const inFlight = new Map()
  const lanes = new Map(['stop', 'run'].map(kind => [kind, { retries: 0 }]))
  const work = new AbortController()
  const notices = { retries: 0 }
  const backoff = retries => Math.min(maxRetryMs, retryMs * 2 ** Math.min(retries, 30))
  const stale = error => error?.code === 'domain/stale-assignment'
  const report = (what, error) => { try { reportError(what, error) } catch { /* reporting must not break the lanes */ } }

  function active() {
    if (ended || work.signal.aborted) throw fail('unavailable', 'SuperAgent is closing or unavailable.')
  }
  async function workspacePath(workspace, signal = work.signal) {
    if (!workspace || !isAbsolute(workspace.path)) throw fail('workspace-unavailable', 'Select a registered local DSH workspace.')
    signal.throwIfAborted()
    const timer = new AbortController()
    try {
      const resolved = async () => {
        const path = await realpath(workspace.path)
        if (!(await stat(path)).isDirectory() || path !== workspace.path) {
          // Never follow a changed workspace link on a later attempt.
          throw fail('workspace-unavailable', 'The registered workspace directory changed. Re-register it in DSH.')
        }
        return path
      }
      return await Promise.race([resolved(), delay(workspaceMs, undefined, { signal: AbortSignal.any([timer.signal, signal]), ref: false }).then(() => {
        throw fail('workspace-unavailable', 'The registered workspace directory did not respond in time.')
      })])
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw fail('workspace-unavailable', 'The registered workspace directory is unavailable.')
    } finally { timer.abort() }
  }
  function operation(run) {
    active()
    try {
      const ticket = run()
      wake()
      return ticket
    } catch (error) {
      if (error instanceof RemoteError) throw error
      if (domainCodes.has(error?.code)) throw new RemoteError(error.code, error.message, {})
      report('Could not commit a SuperAgent operation', error)
      wake() // A lost commit acknowledgement may still have left durable work.
      throw fail('operation-unconfirmed', 'The host could not confirm that the operation was committed. Check the workbench and retry the same request.')
    }
  }

  async function persist(operation, signal, witness = false) {
    for (let retries = 0; !signal.aborted; retries++) {
      try { operation(); return } catch (error) {
        if (witness && domainCodes.has(error?.code)) throw error
        if (stale(error)) return
        report(witness ? 'Could not record a native Worker receipt; retrying the same receipt'
          : 'Could not settle a durable SuperAgent effect; retrying the same outcome', error)
      }
      try { await delay(backoff(retries), undefined, { signal, ref: false }) } catch (error) {
        if (signal.aborted) break
        throw error
      }
    }
    if (witness) signal.throwIfAborted()
  }

  async function perform(effect, ticket, signal) {
    const args = { ticketId: effect.ticketId, assignmentId: effect.assignmentId, epoch: effect.epoch, effectId: effect.id }
    const recordedArgs = { ...args, ...(effect.inputId === undefined ? {} : { inputId: effect.inputId }), recorded: true }
    let started = false
    let recorded = false
    let outcome
    try {
      signal.throwIfAborted()
      if (effect.kind === 'stop') {
        await worker.stop({ ticketId: effect.ticketId, sessionId: effect.workerSessionId, ticket, effect, signal,
          reason: 'Stopped in SuperAgent workbench' })
        outcome = () => domain.onStopped(args)
      } else {
        let result
        if (effect.firstClaim === false) {
          // A cold claim has no new authority to call the provider. Read its
          // original native transcript before any gate for fresh execution.
          result = await worker.reconcile({ ticket, effect, signal })
        } else {
          const currentPath = await workspacePath(workspaceRegistry.get(effect.workspaceId), signal)
          signal.throwIfAborted()
          if (currentPath !== effect.workspacePath) throw fail('workspace-unavailable', 'The work order no longer points to the same directory.')
          result = await worker.run({
            ticket, effect, signal,
            observedBound: ({ sessionId, workspaceId }) => {
              signal.throwIfAborted()
              if (sessionId !== effect.workerSessionId || workspaceId !== effect.workspaceId) throw new Error('Unexpected Worker binding')
              domain.markWorkerBound(args)
            },
            observedStarted: evidence => {
              signal.throwIfAborted()
              started = true
              if (evidence?.recorded === true) {
                const witnessSignal = evidence.signal ? AbortSignal.any([evidence.signal, signal]) : signal
                return persist(() => { domain.onRunning(recordedArgs); recorded = true }, witnessSignal, true)
              }
              return domain.onRunning(args)
            },
          })
        }
        const payload = result.kind === 'report' ? { report: result.report }
          : result.kind === 'question' ? { question: result.text } : undefined
        if (!payload) throw new Error('Worker returned an unsupported result')
        outcome = () => {
          // A recovered result independently proves the native inbox receipt.
          // Keep that result even if writing the intermediate receipt fails.
          if (!recorded) { domain.onRunning(recordedArgs); recorded = true }
          domain.onResult({ ...args, ...payload })
        }
      }
    } catch (error) {
      if (signal.aborted || stale(error)) return
      // Expose only safe summaries, not provider payloads, paths or logs.
      const trusted = error?.code === 'super-agent/workspace-unavailable' || error?.expose === true
      const text = trusted ? String(error.message) : (effect.kind === 'stop'
        ? 'The host could not confirm that this worker stopped.'
        : 'The worker could not produce a report. Check the DSH model and session configuration before retrying.')
      outcome = () => domain.onFailure({ ...args, error: text, uncertain: started || !effect.firstClaim || error?.uncertain === true })
    }
    // Native work has finished. Persist its exact outcome until SQLite
    // acknowledges it or fences it; never run the Worker again to retry this.
    await persist(outcome, signal)
  }
  function cancelRun({ ticketId, assignmentId, epoch }) {
    for (const item of inFlight.values()) {
      if (item.kind === 'run' && item.ticketId === ticketId && item.assignmentId === assignmentId && item.epoch === epoch) item.cancel.abort()
    }
  }
  function launch(effect) {
    // All preparation reads are part of pump retry, not Worker failure. Do
    // them before claiming, so a read failure cannot strand a fresh claim.
    const ticket = domain.get(effect.ticketId)
    const binding = domain.getBinding(effect.ticketId)
    if (!ticket || !binding) return false
    const claimed = domain.claimEffect(effect)
    if (!claimed) return false
    const cancel = new AbortController()
    if (claimed.kind === 'stop') cancelRun(claimed)
    const signal = AbortSignal.any([work.signal, cancel.signal])
    const done = Promise.resolve().then(() => perform(claimed, {
      ...ticket, workspacePath: binding.workspacePath, workerSessionCreated: binding.workerSessionCreated === true,
    }, signal)).catch(error => { report('Unexpected SuperAgent effect error', error) }).finally(() => {
      inFlight.delete(claimed.id)
      wake()
    })
    inFlight.set(claimed.id, { kind: claimed.kind, ticketId: claimed.ticketId, assignmentId: claimed.assignmentId, epoch: claimed.epoch, cancel, done })
    return true
  }
  function pumpNotices() {
    if (!deliverNotice || notices.timer || notices.done) return
    let changed = false
    let failed = false
    notices.done = Promise.resolve().then(async () => {
      // At most the head per originating Session. A cold/archived destination
      // waits for its own lifecycle; it never blocks other Router Sessions.
      for (const notice of domain.routerNotices()) {
        if (work.signal.aborted) return
        try {
          const target = domain.noticeTarget(notice)
          if (!target || await deliverNotice(notice, target, work.signal)) {
            work.signal.throwIfAborted()
            domain.settleNotice(notice.id)
            changed = true
          }
        } catch (error) {
          if (work.signal.aborted) return
          failed = true
          report('Could not confirm a native Router notice; will retry the same notice', error)
        }
      }
    }).catch(error => {
      failed = true
      report('Could not read the Router notice queue', error)
    }).finally(() => {
      notices.done = undefined
      if (ended) return
      if (failed) {
        notices.timer = setTimeout(() => { notices.timer = undefined; wake() }, backoff(notices.retries++))
        notices.timer.unref?.()
      } else {
        notices.retries = 0
        if (changed || notices.dirty) { notices.dirty = false; wake() }
      }
    })
  }
  function pump() {
    if (ended) return
    if (notices.done) notices.dirty = true
    else { notices.dirty = false; pumpNotices() }
    // Back off each lane independently. Failure in one lane may not mask a
    // stop request, and callers waking the pump cannot bypass its backoff.
    for (const [kind, lane] of lanes) {
      if (lane.timer || [...inFlight.values()].some(item => item.kind === kind)) continue
      try {
        const effect = domain.nextEffect({ kind, excludeIds: [...inFlight.keys()] })
        if (effect && !launch(effect)) throw new Error('Queue effect could not be claimed')
        lane.retries = 0
      } catch (error) {
        report(`Could not advance SuperAgent ${kind} queue; retrying`, error)
        lane.timer = setTimeout(() => { lane.timer = undefined; wake() }, backoff(lane.retries++))
        lane.timer.unref?.()
      }
    }
  }
  function wake() {
    if (ended || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      pump()
    })
  }

  async function currentReply(ticketId) {
    active()
    const unavailable = () => fail('router-reply-unavailable', 'There is no current Router question for this ticket.')
    const target = domain.replyTarget(ticketId)
    if (!target) throw unavailable()
    const registered = workspaceRegistry.get(target.workspaceId)
    if (await workspacePath(registered) !== target.workspacePath || workspaceRegistry.get(target.workspaceId)?.path !== target.workspacePath) throw unavailable()
    active()
    const current = domain.replyTarget(ticketId)
    if (!current || current.question.id !== target.question.id || current.question.revision !== target.question.revision
      || current.routerSessionId !== target.routerSessionId) throw unavailable()
    return current
  }

  return {
    start: wake,
    replyTarget: currentReply,
    list() { active(); return domain.list() },
    activitySources() { active(); return domain.activitySources() },
    workspaces() {
      active()
      return workspaceRegistry.list().map(({ id, title }) => ({ id, label: title || id }))
    },
    async create(request, router) {
      active()
      const prior = domain.getReceipt(request.requestId)
      if (!router && prior?.operation === 'submit') {
        const original = domain.getBinding(prior.ticketId)
        if (original) return operation(() => domain.submit({ ...request,
          workspaceLabel: prior.ticket.workspaceLabel, workspacePath: original.workspacePath,
        }))
      }
      const registered = workspaceRegistry.get(request.workspaceId)
      const signal = router ? AbortSignal.any([router.signal, work.signal]) : work.signal
      const path = await workspacePath(registered, signal)
      signal.throwIfAborted()
      let current = registered
      let origin
      if (router) {
        // Reauthorize every native replay after the directory check, at the
        // synchronous commit boundary. A receipt is not a permission grant.
        const verified = router.verify()
        current = verified.workspace
        origin = verified.origin
        if (path !== router.expectedWorkspacePath || current.id !== request.workspaceId || current.path !== path) {
          throw fail('workspace-unavailable', 'The Router Session no longer belongs to its original registered directory.')
        }
      }
      const label = prior?.operation === 'submit' ? prior.ticket.workspaceLabel : current.title || current.id
      return operation(() => domain.submit({ ...request, workspaceLabel: label, workspacePath: path, routerOrigin: origin }))
    },
    input: request => operation(() => domain.input(request)),
    answer(request, router) {
      if (!router) return operation(() => domain.answer(request))
      return (async () => {
        active()
        const mismatch = () => fail('router-source-mismatch', 'This question is not available in this conversation.')
        const prior = domain.getBinding(request.ticketId)
        // Reject other conversations before performing any filesystem check.
        if (!prior || router.verify(prior) !== prior.routerSessionId || !prior.routerSessionId) throw mismatch()
        const signal = router.signal ? AbortSignal.any([work.signal, router.signal]) : work.signal
        if (await workspacePath(workspaceRegistry.get(prior.workspaceId), signal) !== prior.workspacePath) throw mismatch()
        return operation(() => {
          signal.throwIfAborted()
          const binding = domain.getBinding(request.ticketId)
          const routerSessionId = router.verify(binding)
          if (!routerSessionId || routerSessionId !== prior.routerSessionId || routerSessionId !== binding?.routerSessionId
            || binding.workspaceId !== prior.workspaceId || binding.workspacePath !== prior.workspacePath
            || workspaceRegistry.get(binding.workspaceId)?.path !== prior.workspacePath) throw mismatch()
          return domain.answer({ ...request, routerSessionId })
        })
      })()
    },
    review: ({ decision, note, ...request }) => operation(() => domain.review({ ...request, decision: decision === 'approve' ? 'accept' : 'reject', ...(note ? { text: note } : {}) })),
    stop(request) {
      const ticket = operation(() => domain.stop(request))
      // A committed stop revokes the current run immediately, even while the
      // cancellation lane is backing off. Replayed old receipts are fenced.
      if (ticket.status === 'stopping') cancelRun({ ...ticket, ticketId: ticket.id })
      return ticket
    },
    retry: request => operation(() => domain.retry(request)),
    close() {
      if (shutdown) return shutdown
      ended = true
      work.abort()
      for (const lane of lanes.values()) clearTimeout(lane.timer)
      clearTimeout(notices.timer)
      shutdown = (async () => {
        try { await worker.dispose() } finally { await Promise.allSettled([notices.done, ...[...inFlight.values()].map(item => item.done)]) }
      })()
      return shutdown
    },
  }
}
