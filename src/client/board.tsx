/** 5-column Kanban board and single-pane collapsible IssuePeek drawer (zero secondary tabs). */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, usePoll, type StateView, type TicketPageView, type TicketRow } from './api.ts'
import { AgentAvatar, Button, DisclosureRow, Icon, PriorityIcon, ShimmerText, StateDot, StatusIcon, Tag,
  type CardPriorityLevel, type KanbanStatusKey } from './controls.tsx'
import { displayStatusMark, reportDot } from './marks.ts'
import type { MemoryEntry } from './memory-api.ts'
import { usePanel } from './provider.tsx'
import { ThreadChip } from './rows.tsx'
import { actorName, formatDuration, formatTokens, reasonLabel, valueLabel, when } from './text.ts'
import { Hint, KeyValues, LabelValue, LoadState, MarkdownLite, SessionButton, SetupMessage, StageMark, When } from './widgets.tsx'

export type LaneKey = KanbanStatusKey
export type BoardFilter = 'all' | 'working' | 'blocked'
export const LANES: readonly LaneKey[] = ['todo', 'in_progress', 'in_review', 'blocked', 'done']

function shortModel(model: string | undefined): string {
  if (!model) return ''
  const slash = model.lastIndexOf('/')
  return slash >= 0 ? model.slice(slash + 1) : model
}

function cardPriority(ticket: Pick<TicketRow, 'lane' | 'displayStatus' | 'strength'>): CardPriorityLevel {
  if (ticket.lane === 'blocked' || ticket.displayStatus === 'failed' || ticket.displayStatus === 'delivery_failed') return 'urgent'
  return ticket.strength === 'explicit' ? 'high' : 'medium'
}

function agentSeedOf(ticket: Pick<TicketRow, 'model' | 'sessionId' | 'id'>): string {
  return shortModel(ticket.model) || ticket.sessionId || ticket.id
}

function BoardCard({ ticket, selected, onSelect }: {
  ticket: TicketRow
  selected: boolean
  onSelect: (ticket: TicketRow, opener: HTMLElement) => void
}) {
  const { t } = usePanel()
  const mark = displayStatusMark(t, ticket)
  const priority = cardPriority(ticket)
  const modelName = shortModel(ticket.model)
  const actorLabel = modelName || t('workerAgent')
  const seed = agentSeedOf(ticket)
  const bgCount = ticket.background.runningJobs + ticket.background.runningSubagents
  const titleText = ticket.title.trim() || `SA-${ticket.number}`
  const timeText = when(ticket.updatedAt, t('lang'))

  return <div role="button" tabIndex={0} className="dt-card" data-card={ticket.id} data-lane={ticket.lane}
    data-peeked={selected || undefined} aria-label={t('peekTicket', { title: titleText })} aria-expanded={selected}
    onClick={event => onSelect(ticket, event.currentTarget)}
    onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onSelect(ticket, event.currentTarget)
      }
    }}>
    <div className="dt-card-top">
      <div className="dt-card-id-wrap">
        <PriorityIcon priority={priority} size={14} />
        <span className="dt-card-id">SA-{ticket.number}</span>
      </div>
      {ticket.activity.spinning ? (
        <span className="dt-working-badge">
          <AgentAvatar seed={seed} size={15} />
          <ShimmerText active>{t('workingNow')}</ShimmerText>
        </span>
      ) : ticket.lane === 'blocked' ? (
        <span className={ticket.displayStatus === 'needs_input' ? 'dt-card-cue dt-card-cue-warn' : 'dt-card-cue dt-card-cue-err'}>
          {mark.label}
        </span>
      ) : null}
    </div>

    <p className="dt-card-title" title={titleText}>{titleText}</p>

    {(ticket.worktreeName || bgCount > 0) && <div className="dt-card-chips">
      {ticket.worktreeName && <span className="dt-project-pill" title={ticket.worktreeName}>
        <Icon name="folder" size={11} />
        <span className="dt-project-pill-text">{ticket.worktreeName}</span>
      </span>}
      {bgCount > 0 && <span className="dt-project-pill">
        <Icon name="cpu" size={11} />
        <span className="dt-project-pill-text">{t('backgroundBadge', { count: bgCount })}</span>
      </span>}
    </div>}

    <div className="dt-card-foot">
      <span className="dt-card-actor" title={actorLabel}>
        <AgentAvatar seed={seed} size={18} />
        <span className="dt-card-actor-name">{actorLabel}</span>
      </span>
      {timeText && <span className="dt-card-updated">{t('updatedAgo', { time: timeText })}</span>}
    </div>
  </div>
}

export function TelemetryCard({ detail }: { detail: TicketPageView }) {
  const { t } = usePanel()
  const { telemetry } = detail
  const { usage } = telemetry
  const duration = formatDuration(detail.durationMs) || t('empty')
  return <div className="dt-stat-grid">
    <div className="dt-stat-box">
      <span className="dt-stat-label">{t('modelLabel')}</span>
      <span className="dt-stat-val dt-mono" title={detail.model ?? telemetry.model}>{shortModel(detail.model ?? telemetry.model) || t('empty')}</span>
    </div>
    <div className="dt-stat-box">
      <span className="dt-stat-label">{t('durationLabel')}</span>
      <span className="dt-stat-val dt-mono">{duration}</span>
    </div>
    <div className="dt-stat-box">
      <span className="dt-stat-label">{t('stepsLabel')} / {t('toolCallsLabel')}</span>
      <span className="dt-stat-val dt-mono">{telemetry.steps} / {telemetry.toolCalls}</span>
    </div>
    <div className="dt-stat-box">
      <span className="dt-stat-label">{t('tokensTotal')}</span>
      <span className="dt-stat-val dt-mono" title={`${t('tokensInput')}: ${usage.inputTokens} · ${t('tokensCache')}: ${usage.cacheReadTokens} · ${t('tokensOutput')}: ${usage.outputTokens}`}>
        {formatTokens(usage.totalTokens)}
      </span>
    </div>
  </div>
}

export function WorkspaceChangesSection({ detail }: { detail: TicketPageView }) {
  const { t } = usePanel()
  const { workspace } = detail
  const git = workspace.git
  const rows: [string, ReactNode][] = [
    ...(workspace.worktreeName ? [[t('worktreeLabel'), <span className="dt-mono">{workspace.worktreeName}</span>] as [string, ReactNode]] : []),
    ...(workspace.targetDirectory ? [[t('targetWorkspace'), <span className="dt-mono">{workspace.targetDirectory}</span>] as [string, ReactNode]] : []),
    ...(workspace.baseCommit ? [[t('baseCommit'), <span className="dt-mono">{workspace.baseCommit}</span>] as [string, ReactNode]] : []),
    [t('originWorkspace'), <span className="dt-mono">{workspace.originDirectory || t('empty')}</span>],
    [t('executionDirectory'), <span className="dt-mono">{workspace.directory || t('empty')}</span>],
  ]
  return <div className="dt-inspector-stack">
    <KeyValues rows={rows} />
    {!git ? <Hint>{t('noGitRepo')}</Hint> : <>
      <div className="dt-git-bar">
        <span className="dt-meta-pill"><Icon name="branch" size={12} /><span className="dt-mono">{git.branch}</span></span>
        {git.head && <span className="dt-mono">@{git.head}</span>}
        <Tag tone={git.dirty ? 'warning' : 'success'}>{t(git.dirty ? 'gitDirty' : 'gitClean')}</Tag>
        {(git.additions > 0 || git.deletions > 0) && <span className="dt-diff-stat">
          <span className="dt-diff-add">+{git.additions}</span>
          <span className="dt-diff-del">-{git.deletions}</span>
        </span>}
      </div>
      {git.changedFiles.length > 0 && <div className="dt-peek-section">
        <div className="dt-peek-label">{t('changedFilesTitle')} ({git.changedFiles.length})</div>
        <ul className="dt-file-list">
          {git.changedFiles.map(file => <li key={file.path} className="dt-file-row">
            <span className="dt-file-badge" data-status={file.status}>{file.status[0]!.toUpperCase()}</span>
            <span className="dt-file-path dt-mono" title={file.path}>{file.path}</span>
            {(file.additions > 0 || file.deletions > 0) && <span className="dt-diff-stat">
              {file.additions > 0 && <span className="dt-diff-add">+{file.additions}</span>}
              {file.deletions > 0 && <span className="dt-diff-del">-{file.deletions}</span>}
            </span>}
          </li>)}
        </ul>
      </div>}
      {git.commits.length > 0 && <div className="dt-peek-section">
        <div className="dt-peek-label">{t('recentCommitsTitle')}</div>
        <ul className="dt-plain-list">
          {git.commits.map(commit => <li key={commit.hash} className="dt-commit-row">
            <span className="dt-mono dt-commit-hash">{commit.hash}</span>
            <span className="dt-commit-msg" title={commit.subject}>{commit.subject}</span>
            {commit.at && <When at={commit.at} />}
          </li>)}
        </ul>
      </div>}
    </>}
  </div>
}

export function BackgroundTasksSection({ detail }: { detail: TicketPageView }) {
  const { t } = usePanel()
  const { jobs, subagents } = detail.backgroundTasks
  const { recentTools } = detail.telemetry
  return <div className="dt-inspector-stack">
    <div className="dt-peek-section">
      <div className="dt-peek-label">{t('subagentsTitle')} ({subagents.length})</div>
      {!subagents.length ? <Hint>{t('noSubagents')}</Hint> : <ul className="dt-plain-list">
        {subagents.map(sub => <li key={sub.id} className="dt-task-row">
          <StateDot state={sub.status === 'running' ? 'ongoing' : 'idle'} />
          <span className="dt-mono dt-task-name" title={sub.id}>{sub.id}</span>
          {sub.model && <span className="dt-meta-pill">{shortModel(sub.model)}</span>}
          <SessionButton variant="outline" sessionId={sub.id} label={t('openSubagentSession')} />
        </li>)}
      </ul>}
    </div>
    <div className="dt-peek-section">
      <div className="dt-peek-label">{t('backgroundJobsTitle')} ({jobs.length})</div>
      {!jobs.length ? <Hint>{t('noBackgroundJobs')}</Hint> : <ul className="dt-plain-list">
        {jobs.map(job => <li key={job.id} className="dt-task-row">
          <StateDot state={job.running ? 'ongoing' : job.status === 'failed' ? 'error' : 'done'} />
          <span className="dt-mono dt-task-name" title={job.label}>{job.label}</span>
          {job.leftToPerson && <Tag tone="info">{t('leftToPersonBadge')}</Tag>}
          <Tag tone={job.running ? 'info' : job.status === 'failed' ? 'danger' : 'neutral'}>{job.status}</Tag>
        </li>)}
      </ul>}
    </div>
    {recentTools.length > 0 && <div className="dt-peek-section">
      <div className="dt-peek-label">{t('recentToolsTitle')}</div>
      <ul className="dt-plain-list">
        {recentTools.map((tool, index) => <li key={`${tool.name}-${index}`} className="dt-task-row">
          <span className="dt-tool-pill">{tool.name}</span>
          {tool.preview && <span className="dt-mono dt-task-arg" title={tool.preview}>{tool.preview}</span>}
        </li>)}
      </ul>
    </div>}
  </div>
}

export function TimelineFeed({ detail }: { detail: TicketPageView }) {
  const { t } = usePanel()
  return <ol className="dt-timeline">
    {detail.timeline.map(item => {
      if (item.kind === 'origin') {
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state="done" />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{t('timelineOrigin', { actor: actorName(t, item.actor) })}</span>
              <When at={item.at} />
            </div>
            {item.text && <div className="dt-timeline-body"><MarkdownLite text={item.text} /></div>}
          </div>
        </li>
      }
      if (item.kind === 'decision') {
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state="done" />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{t('timelineDecision', { strength: valueLabel(t, 'strength', item.strength) })}</span>
              <When at={item.at} />
            </div>
            {item.scope && <span className="dt-hint">{item.scope}</span>}
          </div>
        </li>
      }
      if (item.kind === 'assignment') {
        const dur = formatDuration(item.durationMs)
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state={item.state === 'running' ? 'ongoing' : 'idle'} />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{t('timelineAssignment', { number: item.number })}</span>
              <span className="dt-row-meta">{dur && <span className="dt-mono">{dur}</span>}<When at={item.at} /></span>
            </div>
          </div>
        </li>
      }
      if (item.kind === 'input') {
        const who = item.actor ? actorName(t, item.actor) : valueLabel(t, 'inputKind', item.inputKind)
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state={item.delivered ? 'done' : 'warning'} />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{who}</span>
              <span className="dt-row-meta">
                {!item.delivered && <Tag tone="warning">{t('inputUndelivered')}</Tag>}
                <When at={item.at} />
              </span>
            </div>
            {item.text && <div className="dt-timeline-body"><MarkdownLite text={item.text} /></div>}
          </div>
        </li>
      }
      if (item.kind === 'question') {
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state="warning" />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{t('timelineQuestion')}</span>
              <When at={item.at} />
            </div>
            <div className="dt-banner"><MarkdownLite text={item.question} /></div>
          </div>
        </li>
      }
      if (item.kind === 'report') {
        return <li key={item.id} className="dt-timeline-item">
          <StateDot state={reportDot(item.reportState)} />
          <div className="dt-timeline-main">
            <div className="dt-timeline-head">
              <span className="dt-timeline-title">{t('timelineReport', {
                number: item.assignmentNumber,
                state: valueLabel(t, 'report', item.reportState),
              })}</span>
              <When at={item.at} />
            </div>
            {item.summary && <div className="dt-timeline-body"><MarkdownLite text={item.summary} /></div>}
          </div>
        </li>
      }
      const outcome = valueLabel(t, 'outcome', item.outcome)
      const reason = reasonLabel(t, item.reason)
      return <li key={item.id} className="dt-timeline-item">
        <StateDot state="idle" />
        <div className="dt-timeline-main">
          <div className="dt-timeline-head">
            <span className="dt-timeline-title">{t('timelineEnded', { outcome })}</span>
            <When at={item.at} />
          </div>
          {reason && <span className="dt-hint">{reason}</span>}
        </div>
      </li>
    })}
  </ol>
}

function IssuePeek({ ticket, appliedMemories, onOpenProjectMemory, onClose }: {
  ticket: TicketRow
  appliedMemories: readonly MemoryEntry[]
  onOpenProjectMemory: () => void
  onClose: () => void
}) {
  const { t, call } = usePanel()
  const { data: detail, error: detailError } = usePoll(() => call('GET tickets/:id', { id: ticket.id }), [ticket.id], 4000)
  const [openSummary, setOpenSummary] = useState(true)
  const [openChanges, setOpenChanges] = useState(true)
  const [openTasks, setOpenTasks] = useState(() => ticket.background.runningJobs + ticket.background.runningSubagents > 0)
  const [openTimeline, setOpenTimeline] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose])

  const mark = displayStatusMark(t, detail ?? ticket)
  const priority = cardPriority(ticket)
  const seed = agentSeedOf(ticket)
  const modelLabel = shortModel(detail?.model ?? ticket.model) || t('workerAgent')
  const git = detail?.workspace.git
  const changedCount = git?.changedFiles.length ?? 0
  const tasksCount = (detail?.backgroundTasks.jobs.length ?? ticket.background.runningJobs)
    + (detail?.backgroundTasks.subagents.length ?? ticket.background.runningSubagents)
  const timelineCount = detail?.timeline.length ?? 0
  const titleText = ticket.title.trim() || `SA-${ticket.number}`
  const appliedSummary = appliedMemories.slice(0, 2).map(m => m.value.slice(0, 22)).join(' · ')

  const renderDetailDependent = (render: (loaded: TicketPageView) => ReactNode) => {
    if (detail) return render(detail)
    if (detailError) {
      return detailError instanceof ApiError && detailError.missing
        ? <Hint>{t('ticketNotFound')}</Hint>
        : <LoadState error={detailError} loading={false} />
    }
    return <Hint>{t('loading')}</Hint>
  }

  return <aside className="dt-peek" aria-label={titleText}>
    <div className="dt-peek-bar">
      <div className="dt-peek-crumb">
        {ticket.worktreeName && <>
          <span className="dt-peek-folder" title={ticket.worktreeName}>
            <Icon name="folder" size={13} />
            <span className="dt-peek-folder-name">{ticket.worktreeName}</span>
          </span>
          <Icon name="chevron-right" size={12} />
        </>}
        <span className="dt-peek-id">SA-{ticket.number}</span>
      </div>
      <div className="dt-peek-bar-right">
        {ticket.activity.spinning && <span className="dt-peek-live">
          <AgentAvatar seed={seed} size={15} />
          <ShimmerText active>{t('workingNow')}</ShimmerText>
        </span>}
        <button type="button" className="dt-icon-btn" aria-label={t('close')} title={t('close')} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>

    <div className="dt-peek-scroll">
      <h3 className="dt-peek-title">{titleText}</h3>

      <div className="dt-prop-pills">
        <span className="dt-prop-pill">
          <StatusIcon status={ticket.lane} size={13} />
          <span>{t(`lane.${ticket.lane}`)}</span>
        </span>
        <StageMark state={mark.dot} icon={mark.icon} label={mark.label} />
        <span className="dt-prop-pill">
          <PriorityIcon priority={priority} size={13} />
          <span>{valueLabel(t, 'strength', ticket.strength)}</span>
        </span>
        <span className="dt-prop-pill" title={modelLabel}>
          <AgentAvatar seed={seed} size={14} />
          <span className="dt-prop-pill-text">{modelLabel}</span>
        </span>
      </div>

      {appliedSummary && <div className="dt-applied-strip">
        <span className="dt-applied-text"><Icon name="memory" size={13} /><span>{t('peekAppliedMemory', { summary: appliedSummary })}</span></span>
        <button type="button" className="dt-textlink" onClick={onOpenProjectMemory}>{t('peekViewProjectMemory')}</button>
      </div>}

      {ticket.routerAvailability && ticket.routerAvailability !== 'active' && <p className="dt-banner">{t(ticket.routerAvailability)}</p>}

      {ticket.attention ? <div className="dt-banner dt-peek-action-card">
        <div>
          <span className="dt-banner-label">{t('attentionPrefix')}</span>
          <MarkdownLite text={ticket.attention.question} />
        </div>
        <div className="dt-peek-actions">
          {(ticket.answerSession || ticket.routerSessionId) && <SessionButton variant="primary" icon="message"
            sessionId={ticket.answerSession ?? ticket.routerSessionId!} label={t('answerInRouter')} />}
          {ticket.sessionId && <SessionButton variant="ghost" sessionId={ticket.sessionId} label={t('openWorkerScene')} />}
        </div>
      </div> : (ticket.routerSessionId || ticket.sessionId) && <div className="dt-peek-actions">
        {ticket.routerSessionId && <SessionButton variant="primary" icon="message" sessionId={ticket.routerSessionId} label={t('openRouterChat')} />}
        {ticket.sessionId && <SessionButton variant="ghost" sessionId={ticket.sessionId} label={t('openWorkerScene')} />}
      </div>}

      {ticket.note?.error && <p className="dt-banner dt-danger dt-mono">{ticket.note.text}</p>}

      <div className="dt-peek-disclosures">
        <DisclosureRow icon={<Icon name="board" size={14} />} title={t('peekSummarySection')} open={openSummary}
          onToggle={() => setOpenSummary(open => !open)}>
          <div className="dt-disclosure-body">
            {detailError && <LoadState error={detailError} loading={false} />}
            {detail && <TelemetryCard detail={detail} />}
            {(detail?.originPrompt || ticket.originPreview) && <div className="dt-peek-section">
              <div className="dt-peek-label">{t('originPromptTitle')}</div>
              <MarkdownLite text={detail?.originPrompt || ticket.originPreview} />
            </div>}
            <div className="dt-peek-section">
              <div className="dt-peek-label">{t('peekSummary')}</div>
              {ticket.summary ? <MarkdownLite text={ticket.summary} /> : <Hint>{t('peekNoSummary')}</Hint>}
            </div>
            <div className="dt-row-meta">
              <LabelValue label={t('ticketUpdatedLabel')} value={when(ticket.updatedAt, t('lang'))} />
              {ticket.undelivered > 0 && <LabelValue label={t('ticketUndeliveredLabel')} value={ticket.undelivered} />}
            </div>
            {ticket.threads.length > 0 && <div className="dt-peek-chips">
              {ticket.threads.map(thread => <ThreadChip key={thread.key} thread={thread} />)}
            </div>}
          </div>
        </DisclosureRow>

        <DisclosureRow icon={<Icon name="branch" size={14} />}
          title={changedCount > 0 ? `${t('peekChangesSection')} (${changedCount})` : t('peekChangesSection')}
          open={openChanges} onToggle={() => setOpenChanges(open => !open)}
          collapsedContent={git && (git.additions > 0 || git.deletions > 0) ? <span className="dt-diff-stat">
            <span className="dt-diff-add">+{git.additions}</span>
            <span className="dt-diff-del">-{git.deletions}</span>
          </span> : undefined}>
          <div className="dt-disclosure-body">{renderDetailDependent(loaded => <WorkspaceChangesSection detail={loaded} />)}</div>
        </DisclosureRow>

        <DisclosureRow icon={<Icon name="cpu" size={14} />}
          title={tasksCount > 0 ? `${t('peekTasksSection')} (${tasksCount})` : t('peekTasksSection')}
          open={openTasks} onToggle={() => setOpenTasks(open => !open)}>
          <div className="dt-disclosure-body">{renderDetailDependent(loaded => <BackgroundTasksSection detail={loaded} />)}</div>
        </DisclosureRow>

        <DisclosureRow icon={<Icon name="clock" size={14} />}
          title={timelineCount > 0 ? `${t('peekTimelineSection')} (${timelineCount})` : t('peekTimelineSection')}
          open={openTimeline} onToggle={() => setOpenTimeline(open => !open)}>
          <div className="dt-disclosure-body">{renderDetailDependent(loaded => <TimelineFeed detail={loaded} />)}</div>
        </DisclosureRow>
      </div>
    </div>
  </aside>
}

export function TaskWorkbench({
  state,
  items,
  loaded,
  error,
  reload,
  filter,
  search,
  onResetFilters,
  appliedMemories,
  onOpenProjectMemory,
}: {
  state: StateView
  items: readonly TicketRow[]
  loaded: boolean
  error: Error | undefined
  reload: () => Promise<void>
  filter: BoardFilter
  search: string
  onResetFilters: () => void
  appliedMemories: readonly MemoryEntry[]
  onOpenProjectMemory: () => void
}) {
  const { t } = usePanel()
  const [peekId, setPeekId] = useState<string | null>(null)
  const peekOpener = useRef<HTMLElement | null>(null)

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter(item => {
      if (filter === 'working' && !item.activity.spinning) return false
      if (filter === 'blocked' && item.lane !== 'blocked') return false
      if (q) {
        const hay = [`sa-${item.number}`, item.id, item.title, item.worktreeName, item.summary, item.originPreview]
          .filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [items, filter, search])

  const byLane = useMemo(() => {
    const map: Record<LaneKey, TicketRow[]> = { todo: [], in_progress: [], in_review: [], blocked: [], done: [] }
    for (const item of filteredItems) map[item.lane]?.push(item)
    return map
  }, [filteredItems])

  const orderedVisible = useMemo(() => LANES.flatMap(lane => byLane[lane]), [byLane])
  const activePeek = useMemo(() => peekId ? items.find(item => item.id === peekId) : undefined, [items, peekId])

  useEffect(() => {
    if (!peekId || !orderedVisible.length) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector('[role="dialog"]')) return
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.key !== 'j' && event.key !== 'J' && event.key !== 'k' && event.key !== 'K') return
      const index = orderedVisible.findIndex(item => item.id === peekId)
      if (index < 0) return
      event.preventDefault()
      const delta = event.key.toLowerCase() === 'j' ? 1 : -1
      const next = orderedVisible[(index + delta + orderedVisible.length) % orderedVisible.length]
      if (next) setPeekId(next.id)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [peekId, orderedVisible])

  const togglePeek = useCallback((ticket: TicketRow, opener: HTMLElement) => {
    peekOpener.current = opener
    setPeekId(current => current === ticket.id ? null : ticket.id)
  }, [])

  const closePeek = useCallback(() => {
    setPeekId(null)
    const opener = peekOpener.current
    peekOpener.current = null
    queueMicrotask(() => opener?.focus())
  }, [])

  const hasFilter = filter !== 'all' || Boolean(search.trim())

  return <div className="dt-workbench">
    {state.setup.problem && <div className="dt-setup-strip" role="status">
      <Icon name="alert" size={14} />
      <span><SetupMessage problem={state.setup.problem} lead /></span>
    </div>}

    {error && loaded && <div className="dt-error-strip" role="alert">
      <Icon name="alert" size={14} />
      <span>{error.message}</span>
    </div>}

    <main id="dt-page" className="dt-board-viewport">
      {!loaded ? (
        <div className="dt-board-state">
          {error ? <>
            <Icon name="alert" size={20} />
            <p className="dt-error" role="alert">{error.message}</p>
            <Button variant="outline" size="sm" icon={<Icon name="refresh" size={14} />} onClick={() => { void reload() }}>{t('retryLoad')}</Button>
          </> : <p className="dt-hint">{t('loading')}</p>}
        </div>
      ) : <>
        {hasFilter && filteredItems.length === 0 && <div className="dt-filter-empty-bar">
          <span>{t('filterEmpty')}</span>
          <button type="button" className="dt-chip-clear" onClick={onResetFilters}>{t('filterReset')}</button>
        </div>}
        <div className="dt-board">
          {LANES.map(lane => {
            const laneItems = byLane[lane]
            return <section key={lane} className="dt-col" data-col={lane} aria-label={t(`lane.${lane}`)}>
              <div className="dt-col-head">
                <div className="dt-col-heading">
                  <StatusIcon status={lane} size={13} />
                  <h2 className="dt-col-title">{t(`lane.${lane}`)}</h2>
                  <span className="dt-col-count">{laneItems.length}</span>
                </div>
              </div>
              <div className="dt-col-body">
                {laneItems.map(ticket => <BoardCard key={ticket.id} ticket={ticket}
                  selected={activePeek?.id === ticket.id} onSelect={togglePeek} />)}
              </div>
            </section>
          })}
        </div>
        {activePeek && <IssuePeek key={activePeek.id} ticket={activePeek} appliedMemories={appliedMemories}
          onOpenProjectMemory={onOpenProjectMemory} onClose={closePeek} />}
      </>}
    </main>
  </div>
}
