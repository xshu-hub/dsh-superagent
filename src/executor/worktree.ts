/** Resolve and verify the checkout owned by one ticket's Worker Session. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { CreatedWorktree } from '@deepseek-ai/dsh-experimental-worktree'
import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { Execution } from '../core/index.ts'
import { runAsWorker, verifyDirectory } from '../infra/environment.ts'

type Intent = NonNullable<Execution['worktree']>
const samePath = (a: string, b: string) => relative(a, b) === ''
const git = async (ctx: Context, directory: string, signal: AbortSignal, ...args: string[]) =>
  (await runAsWorker(ctx.subprocess, ['git', ...args], directory, signal)).trimEnd()

async function entryExists(path: string): Promise<boolean> {
  try { await lstat(path); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

/** Detect a repository or linked worktree from the filesystem before using Git. */
export async function hasGitMarker(target: string): Promise<boolean> {
  if (!(await stat(target)).isDirectory()) throw new Error('Target workspace is not a directory: ' + target)
  let directory = await realpath(target)
  for (;;) {
    if (await entryExists(join(directory, '.git'))) return true
    const parent = dirname(directory)
    if (directory === parent) return false
    directory = parent
  }
}

/** An ordinary folder gets a ticket directory. A broken repository or inaccessible target must surface its error. */
export async function worktreeIntent(ctx: Context, target: string, branch: string, signal: AbortSignal): Promise<Intent | undefined> {
  if (!await hasGitMarker(target)) return undefined
  const repositoryRoot = await realpath(await git(ctx, target, signal, 'rev-parse', '--show-toplevel'))
  const baseCommit = await git(ctx, target, signal, 'rev-parse', '--verify', 'HEAD^{commit}')
  return { repositoryRoot, baseCommit, branch }
}

function ownedCheckout(ctx: Context, agent: Agent, intent: Intent): CreatedWorktree | undefined {
  const records = ctx.sessionProjections.snapshot(agent.session, ['worktree']).values.worktree ?? []
  return records.find(({ owned, worktree }) => owned && worktree.branch === intent.branch
    && worktree.baseCommit === intent.baseCommit && samePath(worktree.repositoryRoot, intent.repositoryRoot)
    && (!intent.path || samePath(intent.path, worktree.path)))?.worktree
}

/** Validate the effective checkout, including Git's common directory so a different repository cannot claim the same branch. */
export async function verifyCheckout(ctx: Context, record: CreatedWorktree, signal: AbortSignal): Promise<void> {
  const branch = await git(ctx, record.path, signal, 'symbolic-ref', '--short', 'HEAD')
  const top = await git(ctx, record.path, signal, 'rev-parse', '--show-toplevel')
  const common = (cwd: string) => git(ctx, cwd, signal, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  if (branch !== record.branch || !samePath(top, record.path)
    || !samePath(await common(record.path), await common(record.repositoryRoot))) throw new Error('Git checkout no longer matches the ticket: ' + record.path)
}

/** Complete a prepared intent or reconcile a creation committed to the Session before the orchestrator database. */
export async function provisionCheckout(ctx: Context, agent: Agent, intent: Intent, signal: AbortSignal): Promise<CreatedWorktree> {
  const service = ctx.get('worktrees')
  if (!service) throw new Error('Enable Change requests & worktrees (变更请求与工作树) in this DSH profile, then retry the ticket.')
  let record = ownedCheckout(ctx, agent, intent)
  if (!record) {
    if (intent.path) throw new Error('Worker Session has no ownership record for ' + intent.path)
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    if (!samePath(await git(ctx, cwd, signal, 'rev-parse', '--show-toplevel'), intent.repositoryRoot)) {
      throw new Error('Worker is outside the intended source repository: ' + cwd)
    }
    await verifyDirectory(intent.repositoryRoot, ctx.subprocess, signal)
    record = await service.create(agent, { name: intent.branch, from: intent.baseCommit }, signal)
    await ctx.sessionPersistence.flush()
  }
  if (intent.path && !await entryExists(record.path)) {
    const cleanup = await service.cleanupOf(agent.session, null)
    if (cleanup?.status !== 'removed') throw new Error('Recorded worktree is missing; local uncommitted changes cannot be recovered: ' + record.path)
    await git(ctx, record.repositoryRoot, signal, 'show-ref', '--verify', 'refs/heads/' + record.branch)
    const restored = await service.restore(agent, record, signal)
    if (restored.branchRecreated) throw new Error('Only the original baseline could be restored; review the recovered branch before continuing.')
  }
  await verifyCheckout(ctx, record, signal)
  await verifyDirectory(record.path, ctx.subprocess, signal)
  if (!samePath(ctx.workingDirectory.get(agent.session), record.path)) await ctx.workingDirectory.set(agent, record.path, signal)
  return record
}

/** Admission for native Worker turns and follow-ups, including a Session restored under its original project cwd. */
export function inOwnedCheckout(ctx: Context, agent: Agent, intent: Intent): boolean {
  return !!intent.path && !!ctx.get('worktrees') && !!ownedCheckout(ctx, agent, intent)
    && samePath(ctx.workingDirectory.get(agent.session), intent.path)
}
