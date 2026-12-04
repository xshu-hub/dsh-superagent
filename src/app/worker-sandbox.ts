import { AsyncLocalStorage } from 'node:async_hooks'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { symbols, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecutionFailure } from '@deepseek-ai/dsh-tools'
import { liveTicket, type Ticket } from '../core/index.ts'
import { hasGitMarker } from '../executor/worktree.ts'

type SandboxRequest = { session?: Agent['session']; mode?: string }
type SandboxPolicy = {
  [symbols.original]?: SandboxPolicy
  resolve(request?: SandboxRequest): Record<string, unknown>
}
type Boundary = { session: Agent['session']; root: string; extra: string[] }
const fileTools = new Set(['write', 'edit'])
const shellTools = new Set(['bash', 'pwsh'])
const failure = (message: string): ToolExecutionFailure => ({
  isError: true, error: { message }, content: [{ type: 'text', text: message }],
})

/** Apply the DSH sandbox to model tools. Host-owned Forge creation and restoration keep their own policy. */
export function installWorkerSandbox(ctx: Context, ticketOf: (agent: Agent) => Ticket | undefined): () => void {
  const service = () => ctx.get('sandboxPolicy') as SandboxPolicy | undefined
  const active = new AsyncLocalStorage<Boundary>()
  const restore = new Map<SandboxPolicy, () => void>()
  function bindPolicy(view: SandboxPolicy) {
    // Cordis returns a contextual proxy with a new bound function on each lookup.
    const policy = view[symbols.original] ?? view
    if (restore.has(policy)) return
    const original = policy.resolve
    const resolve: SandboxPolicy['resolve'] = function (this: SandboxPolicy, request) {
      const base = original.call(this, request)
      const boundary = active.getStore()
      if (!boundary || request?.session !== boundary.session) return base
      return { ...base, mode: 'workspace-write', workspaceRoot: boundary.root, additionalWritableRoots: boundary.extra }
    }
    policy.resolve = resolve
    restore.set(policy, () => { if (policy.resolve === resolve) policy.resolve = original })
  }
  const remove = ctx.on('tools/execute', async (exec, next) => {
    if (!exec.agent || (!fileTools.has(exec.name) && !shellTools.has(exec.name))) return next()
    const ticket = ticketOf(exec.agent)
    if (!ticket) return next()
    const args = exec.arguments as { sandbox_permissions?: unknown } | undefined
    if (args?.sandbox_permissions !== undefined) return failure('Worker tools cannot widen the ticket write boundary.')
    const policy = service()
    if (!policy || !ctx.get('sandbox') ||
      (fileTools.has(exec.name) && !(ctx.get('fs') as { sandboxMode?: unknown } | undefined)?.sandboxMode)) {
      return failure('The DSH sandbox required for Worker writes and commands is unavailable.')
    }
    const execution = ticket.execution
    const git = execution?.preparation === 'forge' || execution?.preparation === 'detect' || !!execution?.worktree
    const directory = git ? execution?.worktree?.path : execution?.directory
    if (!liveTicket(ticket) || !directory || !isAbsolute(directory)) return failure('The ticket execution directory is unavailable.')
    const root = await realpath(directory).catch(() => '')
    if (!root || (git && relative(root, directory))) return failure('The ticket execution directory changed. Verify it before continuing.')
    const extra: string[] = []
    const target = !git && execution?.target?.path
    // An ordinary directory remains editable. A Git repository always needs a separately provisioned checkout.
    if (target && !await hasGitMarker(target).catch(() => true)) {
      const plain = await realpath(target).catch(() => '')
      if (plain && plain !== root) extra.push(plain)
    }
    bindPolicy(policy)
    return active.run({ session: exec.agent.session, root, extra }, next)
  })
  return () => {
    remove()
    for (const dispose of restore.values()) dispose()
    restore.clear()
  }
}
