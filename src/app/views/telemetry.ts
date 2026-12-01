/** Read-only workspace Git facts and Worker Session token/step/tool telemetry extractors for the task panel inspector. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Commands } from '../../infra/commands.ts'

export type GitFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

export interface ChangedFileView {
  path: string
  status: GitFileStatus
  additions: number
  deletions: number
}

export interface GitCommitView {
  hash: string
  subject: string
  at: string
}

export interface WorkspaceGitView {
  branch: string
  head?: string
  dirty: boolean
  additions: number
  deletions: number
  changedFiles: ChangedFileView[]
  commits: GitCommitView[]
}

const GIT_CACHE_TTL_MS = 3000
const gitCache = new Map<string, { expires: number; value: WorkspaceGitView | null }>()

function parsePorcelainStatus(xy: string): GitFileStatus {
  if (xy === '??') return 'untracked'
  if (xy.includes('R')) return 'renamed'
  if (xy.includes('A')) return 'added'
  if (xy.includes('D')) return 'deleted'
  return 'modified'
}

/**
 * Reads branch, recent commits, and changed-file diff statistics for a ticket's workspace directory when it is a Git repository.
 * Caches results briefly in memory and returns `null` when `directory` is absent, does not exist, or has no `.git` entry.
 */
export async function inspectWorkspaceGit(
  commands: Pick<Commands, 'git'> | undefined,
  directory: string | undefined,
): Promise<WorkspaceGitView | null> {
  if (!commands || !directory) return null
  const now = Date.now()
  const cached = gitCache.get(directory)
  if (cached && cached.expires > now) return cached.value
  const hasGit = await stat(join(directory, '.git')).then(() => true, () => false)
  if (!hasGit) {
    gitCache.set(directory, { expires: now + GIT_CACHE_TTL_MS, value: null })
    return null
  }
  try {
    const [branchOut, headOut, statusOut, numstatOut, logOut] = await Promise.all([
      commands.git(['rev-parse', '--abbrev-ref', 'HEAD'], directory).catch(() => ''),
      commands.git(['rev-parse', '--short', 'HEAD'], directory).catch(() => ''),
      commands.git(['status', '--porcelain=v1', '-uall'], directory).catch(() => ''),
      commands.git(['diff', '--numstat', 'HEAD'], directory).catch(() => commands.git(['diff', '--numstat'], directory).catch(() => '')),
      commands.git(['log', '-n', '5', '--pretty=format:%h%x09%s%x09%aI'], directory).catch(() => ''),
    ])
    const numstats = new Map<string, { additions: number; deletions: number }>()
    for (const raw of numstatOut.split(/\r?\n/)) {
      if (!raw.trim()) continue
      const [addStr, delStr, ...rest] = raw.split('\t')
      const filePath = rest.join('\t').trim()
      if (!filePath) continue
      const additions = Number.parseInt(addStr ?? '0', 10)
      const deletions = Number.parseInt(delStr ?? '0', 10)
      numstats.set(filePath, {
        additions: Number.isFinite(additions) ? additions : 0,
        deletions: Number.isFinite(deletions) ? deletions : 0,
      })
    }
    const changedFiles: ChangedFileView[] = []
    for (const line of statusOut.split(/\r?\n/)) {
      if (line.length < 4) continue
      const xy = line.slice(0, 2)
      const rawPath = line.slice(3).trim()
      const cleanPath = rawPath.includes(' -> ') ? rawPath.split(' -> ').at(-1)!.trim() : rawPath
      const statRow = numstats.get(cleanPath) ?? numstats.get(rawPath) ?? { additions: 0, deletions: 0 }
      changedFiles.push({
        path: cleanPath,
        status: parsePorcelainStatus(xy),
        additions: statRow.additions,
        deletions: statRow.deletions,
      })
    }
    const additions = changedFiles.reduce((sum, item) => sum + item.additions, 0)
    const deletions = changedFiles.reduce((sum, item) => sum + item.deletions, 0)
    const commits: GitCommitView[] = logOut.split(/\r?\n/).filter(Boolean).flatMap(line => {
      const [hash, subject, at] = line.split('\t')
      return hash && subject ? [{ hash: hash.trim(), subject: subject.trim(), at: (at ?? '').trim() }] : []
    })
    const head = headOut.trim()
    const value: WorkspaceGitView = {
      branch: branchOut.trim() || 'HEAD',
      ...(head ? { head } : {}),
      dirty: changedFiles.length > 0,
      additions,
      deletions,
      changedFiles: changedFiles.slice(0, 80),
      commits,
    }
    gitCache.set(directory, { expires: now + GIT_CACHE_TTL_MS, value })
    return value
  } catch {
    gitCache.set(directory, { expires: now + GIT_CACHE_TTL_MS, value: null })
    return null
  }
}

export interface TokenUsageView {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  reasoningTokens: number
  totalTokens: number
}

export interface ToolCallSummaryView {
  name: string
  preview: string
}

export interface SessionTelemetryView {
  model?: string
  turns: number
  steps: number
  toolCalls: number
  recentTools: ToolCallSummaryView[]
  usage: TokenUsageView
}

const EMPTY_TELEMETRY: SessionTelemetryView = {
  turns: 0,
  steps: 0,
  toolCalls: 0,
  recentTools: [],
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 0 },
}

async function loadSessionEvents(context: Context, sessionId: string): Promise<readonly SessionEvent[]> {
  const live = context.agents?.get(sessionId as SessionId)?.session?.snapshotEvents?.()
  if (live) return live
  if (!context.sessionPersistence) return []
  await context.sessionPersistence.flush()
  const events: SessionEvent[] = []
  try {
    await using handle = await context.sessionPersistence.open(sessionId as SessionId, 'read')
    for (let offset = 0; ; ) {
      const page = await handle.read(offset, 512)
      if (!page.events.length) break
      events.push(...page.events)
      offset += page.events.length
    }
  } catch (error) {
    if (error instanceof SessionPersistenceNotFoundError || (error instanceof Error && error.name === 'SessionPersistenceNotFoundError')) {
      return []
    }
    return []
  }
  return events
}

/** Aggregates model route, turns, steps, tool calls, and token usage from a Worker Session's event log. */
export async function inspectSessionTelemetry(context: Context | undefined, sessionId: string): Promise<SessionTelemetryView> {
  if (!context || !sessionId) return EMPTY_TELEMETRY
  const events = await loadSessionEvents(context, sessionId)
  const liveHeader = context.agents?.get(sessionId as SessionId)?.session?.requestHeader?.()
  let model = liveHeader?.config?.model
    ? liveHeader.config.provider ? `${liveHeader.config.provider}/${liveHeader.config.model}` : liveHeader.config.model
    : undefined
  let turns = 0
  let steps = 0
  let assistantMessages = 0
  let toolCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let reasoningTokens = 0
  let totalTokens = 0
  const recentTools: ToolCallSummaryView[] = []

  for (const event of events) {
    if (event.type === 'turn/start') turns++
    else if (event.type === 'step/start') steps++
    else if (event.type === 'request/header') {
      const cfg = (event.data as { header?: { config?: { provider?: string; model?: string } }; config?: { provider?: string; model?: string } })
      const resolved = cfg.header?.config ?? cfg.config
      if (resolved?.model) model = resolved.provider ? `${resolved.provider}/${resolved.model}` : resolved.model
    } else if (event.type === 'tool/call') {
      toolCalls++
      const compact = event.data.arguments.replace(/\s+/g, ' ').trim().slice(0, 80)
      recentTools.push({ name: event.data.name, preview: compact })
      if (recentTools.length > 6) recentTools.shift()
    } else if (event.type === 'assistant/message') {
      assistantMessages++
      const usage = event.data.usage
      if (usage) {
        const inp = usage.inputTokens ?? 0
        const out = usage.outputTokens ?? 0
        const cacheRead = usage.cacheReadTokens ?? 0
        const cacheWrite = usage.cacheWriteTokens ?? 0
        const reasoning = usage.reasoningTokens ?? 0
        inputTokens += inp
        outputTokens += out
        cacheReadTokens += cacheRead
        reasoningTokens += reasoning
        totalTokens += usage.totalTokens ?? (inp + cacheRead + cacheWrite + out)
      }
    }
  }
  return {
    ...(model ? { model } : {}),
    turns,
    steps: steps || assistantMessages,
    toolCalls,
    recentTools: recentTools.reverse(),
    usage: { inputTokens, outputTokens, cacheReadTokens, reasoningTokens, totalTokens },
  }
}
