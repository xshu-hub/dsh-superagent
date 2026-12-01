import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { ROUTER_PRESET } from '../router/index.js'

const unavailable = () => new RemoteError('super-agent/router-unavailable', 'The fixed Router conversation is unavailable; no replacement was created.', {})
const archived = () => new RemoteError('super-agent/router-archived', 'Restore the SuperAgent Router conversation from the DSH archive before reopening it.', {})

/** One persisted native conversation, not a second loop or scheduler. */
export function createResidentRouter(ctx, domain, anchor, { ready = () => undefined, onOpen = () => {}, timeoutMs = 15_000 } = {}) {
  const lifetime = new AbortController()
  let opening
  let handle
  let closing
  const archivedIds = () => ctx.workspaceRegistry.archivedSessionIds
  const assertHeader = (header, resident) => {
    if (!header || header.id !== resident.sessionId || header.cwd !== anchor || header.agentPreset !== ROUTER_PRESET
      || header.isSeeded !== false || header.parentSession !== undefined || header.origin !== undefined
      || (header.delegationDepth !== undefined && header.delegationDepth !== 0)
      || !Number.isSafeInteger(header.createdAt) || header.createdAt <= 0
      || (resident.createdAt != null && header.createdAt !== resident.createdAt)) throw unavailable()
  }
  async function ensure(reserve, signal) {
    signal.throwIfAborted()
    const resident = reserve ? domain.reserveRouter() : domain.residentRouter()
    if (!resident) throw unavailable()
    const id = resident.sessionId
    if (!Array.isArray(archivedIds())) throw unavailable()
    if (archivedIds().includes(id)) throw archived()
    await ready()
    signal.throwIfAborted()
    let agent = ctx.agents.get(id)
    if (!agent) {
      const stored = await ctx.sessionPersistence.stat(id)
      signal.throwIfAborted()
      if (stored) assertHeader(stored.header, resident)
      // A previously sealed record whose journal disappears must not become a new chat.
      if (!stored && (resident.createdAt != null || ctx.sessions.get(id))) throw unavailable()
      try {
        const defaults = ctx.agentDefaultModel
        const agentOptions = {
          get provider() { return defaults.currentSelection().provider },
          get model() { return defaults.currentSelection().model },
          get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
        }
        const setup = async (agentCtx, exact) => {
          signal.throwIfAborted()
          assertHeader(exact.session.header, resident)
          await ctx.agentPresets.mount(agentCtx, ROUTER_PRESET)
        }
        handle = stored ? await ctx.agents.resume({ resumeSessionId: id, agentOptions, setup, signal })
          : await ctx.agents.create({ sessionId: id, meta: { cwd: anchor, agentPreset: ROUTER_PRESET }, agentOptions, setup, signal })
        agent = handle.agent
      } catch (error) {
        // Native user navigation may have resumed the same conversation concurrently.
        signal.throwIfAborted()
        agent = ctx.agents.get(id)
        if (!agent) throw error
      }
    }
    signal.throwIfAborted()
    assertHeader(agent?.session?.header, resident)
    const session = agent.session
    if (agent.id !== id || session.id !== id || ctx.agents.get(id) !== agent || ctx.sessions.get(id) !== session
      || session.inheritedEventCount !== 0 || ctx.agentPresets.presetForSession(session) !== ROUTER_PRESET) throw unavailable()
    if (archivedIds().includes(id)) throw archived()
    // Native DSH disables the composer for a blank session without workspace
    // membership. This dedicated private anchor is never a dispatch target.
    const workspace = await ctx.workspaceRegistry.create(anchor, 'SuperAgent Router')
    signal.throwIfAborted()
    if (workspace.path !== anchor) throw unavailable()
    if (!workspace.sessionIds.includes(id)) await workspace.attachSession(id)
    signal.throwIfAborted()
    if (archivedIds().includes(id)) throw archived()
    if (resident.createdAt == null) {
      const titles = ctx.get?.('sessionTitle')
      if (titles && !titles.get(session)) titles.rename(session, 'SuperAgent Router')
      if (await ctx.sessions.flush(session) !== true) throw unavailable()
      signal.throwIfAborted()
      if (archivedIds().includes(id)) throw archived()
      domain.sealRouter(id, session.header.createdAt)
    }
    onOpen()
    return id
  }
  return {
    open({ reserve = true } = {}) {
      if (lifetime.signal.aborted) return Promise.reject(unavailable())
      if (opening) return opening
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)])
      opening = ensure(reserve, signal).catch(error => {
        if (error?.code === 'super-agent/router-archived') throw error
        throw unavailable()
      }).finally(() => { opening = undefined })
      return opening
    },
    close() {
      if (closing) return closing
      lifetime.abort()
      closing = (async () => {
        await opening?.catch(() => {})
        await handle?.dispose()
      })()
      return closing
    },
  }
}
