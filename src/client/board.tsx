/** Multica-aligned Kanban board: slim 48px view/filter bar, active-agents chip, 5 full-height columns, cards, and floating IssuePeek. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ApiError, usePoll, type StateView, type TicketPageView, type TicketRow } from './api.ts'
import { AgentAvatar, AgentAvatarStack, Button, Icon, PriorityIcon, ShimmerText, StateDot, StatusIcon, Tag,
  type CardPriorityLevel, type IconName, type KanbanStatusKey } from './controls.tsx'
import { displayStatusMark, reportDot } from './marks.ts'
import { usePanel } from './provider.tsx'
import { ThreadChip } from './rows.tsx'
import { actorName, formatDuration, formatTokens, reasonLabel, valueLabel, when } from './text.ts'
import { Hint, KeyValues, LabelValue, LoadState, MarkdownLite, SessionButton, SetupMessage, StageMark, When } from './widgets.tsx'

export type LaneKey = KanbanStatusKey
type ScopeMode = 'all' | 'open' | 'agents'
type AgentStateFilter = 'all' | 'running' | 'idle'
export type InspectorTabId = 'summary' | 'changes' | 'tasks' | 'timeline'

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

function IssuePeek({ ticket, onClose }: { ticket: TicketRow; onClose: () => void }) {
  const { t, call, navigate } = usePanel()
  const [tab, setTab] = useState<InspectorTabId>('summary')
  const { data: detail, error: detailError } = usePoll(() => call('GET tickets/:id', { id: ticket.id }), [ticket.id], 4000)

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
  const changedCount = detail?.workspace.git?.changedFiles.length ?? 0
  const tasksCount = (detail?.backgroundTasks.jobs.length ?? ticket.background.runningJobs)
    + (detail?.backgroundTasks.subagents.length ?? ticket.background.runningSubagents)
  const timelineCount = detail?.timeline.length ?? 0
  const titleText = ticket.title.trim() || `SA-${ticket.number}`

  const tabs: readonly { id: InspectorTabId; icon: IconName; label: string; count?: number }[] = [
    { id: 'summary', icon: 'board', label: t('inspectorTab.summary') },
    { id: 'changes', icon: 'branch', label: t('inspectorTab.changes'), ...(changedCount > 0 ? { count: changedCount } : {}) },
    { id: 'tasks', icon: 'cpu', label: t('inspectorTab.tasks'), ...(tasksCount > 0 ? { count: tasksCount } : {}) },
    { id: 'timeline', icon: 'clock', label: t('inspectorTab.timeline'), ...(timelineCount > 0 ? { count: timelineCount } : {}) },
  ]

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    setTab(tabs[next]!.id)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus()
  }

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
        <button type="button" className="dt-icon-btn" aria-label={t('openFullTicket')} title={t('openFullTicket')}
          onClick={() => navigate({ page: 'ticket', id: ticket.id })}>
          <Icon name="maximize" size={14} />
        </button>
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

      {(ticket.routerSessionId || ticket.sessionId) && <div className="dt-peek-actions">
        {ticket.routerSessionId && <SessionButton variant="outline" icon="message" sessionId={ticket.routerSessionId} label={t('openRouterChat')} />}
        {ticket.sessionId && <SessionButton variant="outline" sessionId={ticket.sessionId} />}
      </div>}

      <div className="dt-inspector-tabs" role="tablist">
        {tabs.map((item, index) => <button key={item.id} type="button" role="tab" className="dt-inspector-tab"
          aria-label={item.label} aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1}
          onClick={() => setTab(item.id)} onKeyDown={event => onTabKeyDown(event, index)}>
          <Icon name={item.icon} size={13} />
          <span>{item.label}</span>
          {item.count !== undefined && <span className="dt-tab-badge">{item.count}</span>}
        </button>)}
      </div>

      <div className="dt-inspector-body">
        {tab === 'summary' && <div className="dt-inspector-stack">
          {detailError && <LoadState error={detailError} loading={false} />}
          {ticket.routerAvailability && ticket.routerAvailability !== 'active' && <p className="dt-banner">{t(ticket.routerAvailability)}</p>}
        {ticket.attention && <div className="dt-banner">
            <span className="dt-banner-label">{t('attentionPrefix')}</span>
            <MarkdownLite text={ticket.attention.question} />
            {ticket.answerSession &&
              <SessionButton variant="outline" icon="message" sessionId={ticket.answerSession} label={t('answerInRouter')} />}
          </div>}
          {ticket.note?.error && <p className="dt-banner dt-danger dt-mono">{ticket.note.text}</p>}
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
        </div>}
        {tab === 'changes' && renderDetailDependent(loaded => <WorkspaceChangesSection detail={loaded} />)}
        {tab === 'tasks' && renderDetailDependent(loaded => <BackgroundTasksSection detail={loaded} />)}
        {tab === 'timeline' && renderDetailDependent(loaded => <TimelineFeed detail={loaded} />)}
      </div>
    </div>
  </aside>
}

export function TaskWorkbench({ state, onOpenGlossary }: { state: StateView; onOpenGlossary: () => void }) {
  const { t, call, navigate } = usePanel()
  const [scope, setScope] = useState<ScopeMode>('all')
  const [scopeOpen, setScopeOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [statusFilters, setStatusFilters] = useState<LaneKey[]>([])
  const [agentStateFilter, setAgentStateFilter] = useState<AgentStateFilter>('all')
  const [peekId, setPeekId] = useState<string | null>(null)
  const peekOpener = useRef<HTMLElement | null>(null)
  const scopeRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)

  const { data, error, reload } = usePoll(() => call('GET tickets', { query: { state: 'all', limit: 500 } }), [])
  const allItems = useMemo(() => data?.items ?? [], [data])

  // Close scope menu or filter popover on outside click or Escape.
  useEffect(() => {
    if (!scopeOpen && !filterOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (scopeOpen && !scopeRef.current?.contains(target)) setScopeOpen(false)
      if (filterOpen && !filterRef.current?.contains(target)) setFilterOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setScopeOpen(false)
        setFilterOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [scopeOpen, filterOpen])

  const workingTickets = useMemo(() => allItems.filter(item => item.activity.spinning), [allItems])
  const workingSeeds = useMemo(() => workingTickets.map(agentSeedOf), [workingTickets])

  const countsByLane = useMemo(() => {
    const map: Record<LaneKey, number> = { todo: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0 }
    for (const item of allItems) map[item.lane] = (map[item.lane] ?? 0) + 1
    return map
  }, [allItems])

  const filteredItems = useMemo(() => allItems.filter(item => {
    if (scope === 'open' && item.lane === 'done') return false
    if (scope === 'agents' && !item.activity.spinning) return false
    if (statusFilters.length > 0 && !statusFilters.includes(item.lane)) return false
    if (agentStateFilter === 'running' && !item.activity.spinning) return false
    if (agentStateFilter === 'idle' && item.activity.spinning) return false
    return true
  }), [allItems, scope, statusFilters, agentStateFilter])

  const byLane = useMemo(() => {
    const map: Record<LaneKey, TicketRow[]> = { todo: [], in_progress: [], in_review: [], blocked: [], done: [] }
    for (const item of filteredItems) map[item.lane]?.push(item)
    return map
  }, [filteredItems])

  const orderedVisible = useMemo(() => LANES.flatMap(lane => byLane[lane]), [byLane])
  const activePeek = useMemo(() => peekId ? allItems.find(item => item.id === peekId) : undefined, [allItems, peekId])

  // J / K keyboard stepping across visible Kanban cards while IssuePeek is open (Multica issue-peek parity).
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

  const toggleStatusFilter = (lane: LaneKey) => {
    setStatusFilters(current => current.includes(lane) ? current.filter(item => item !== lane) : [...current, lane])
  }

  const resetFilters = () => {
    setScope('all')
    setStatusFilters([])
    setAgentStateFilter('all')
  }

  const activeFilterCount = (statusFilters.length > 0 ? 1 : 0) + (agentStateFilter !== 'all' ? 1 : 0)
  const hasAnyConstraint = scope !== 'all' || activeFilterCount > 0
  const visibleLanes = statusFilters.length > 0 ? LANES.filter(lane => statusFilters.includes(lane)) : LANES
  const scopeLabel = t(scope === 'all' ? 'allIssues' : scope === 'open' ? 'openIssues' : 'myAgentsWork')

  return <div className="dt-workbench">
    <div className="dt-board-bar">
      <div className="dt-bar-left">
        <div ref={scopeRef} className="dt-pop-anchor">
          <button type="button" className="dt-scope-btn" aria-haspopup="menu" aria-expanded={scopeOpen}
            onClick={() => { setScopeOpen(open => !open); setFilterOpen(false) }}>
            <Icon name="list-todo" size={16} />
            <span className="dt-scope-label">{scopeLabel}</span>
            <Icon name="chevron-down" size={12} />
          </button>
          {scopeOpen && <div className="dt-menu" role="menu">
            {([
              ['all', t('allIssues'), allItems.length],
              ['open', t('openIssues'), allItems.filter(item => item.lane !== 'done').length],
              ['agents', t('myAgentsWork'), workingTickets.length],
            ] as const).map(([key, label, count]) => <button key={key} type="button" role="menuitemradio"
              aria-checked={scope === key} className="dt-menu-item"
              onClick={() => { setScope(key); setScopeOpen(false) }}>
              <span className="dt-menu-check">{scope === key && <Icon name="check" size={13} />}</span>
              <span className="dt-menu-text">{label}</span>
              <span className="dt-menu-count">{count}</span>
            </button>)}
          </div>}
        </div>

        <div ref={filterRef} className="dt-pop-anchor">
          <button type="button" className="dt-icon-btn" aria-label={t('filterTooltip')} title={t('filterTooltip')}
            aria-haspopup="dialog" aria-expanded={filterOpen} data-active={activeFilterCount > 0 || undefined}
            onClick={() => { setFilterOpen(open => !open); setScopeOpen(false) }}>
            <Icon name="filter" size={15} />
            {activeFilterCount > 0 && <span className="dt-filter-badge">{activeFilterCount}</span>}
          </button>
          {filterOpen && <div className="dt-filter-pop" role="region" aria-label={t('filterTooltip')}>
            <div className="dt-filter-group">
              <div className="dt-filter-heading">{t('filterStatus')}</div>
              {LANES.map(lane => {
                const checked = statusFilters.includes(lane)
                return <button key={lane} type="button" role="checkbox" aria-checked={checked} className="dt-menu-item"
                  onClick={() => toggleStatusFilter(lane)}>
                  <span className="dt-menu-check">{checked && <Icon name="check" size={13} />}</span>
                  <StatusIcon status={lane} size={13} />
                  <span className="dt-menu-text">{t(`lane.${lane}`)}</span>
                  <span className="dt-menu-count">{countsByLane[lane]}</span>
                </button>
              })}
            </div>
            <div className="dt-filter-group">
              <div className="dt-filter-heading">{t('filterAgentState')}</div>
              {([
                ['running', t('filterAgentRunning'), workingTickets.length],
                ['idle', t('filterAgentIdle'), allItems.length - workingTickets.length],
              ] as const).map(([value, label, count]) => {
                const checked = agentStateFilter === value
                return <button key={value} type="button" role="checkbox" aria-checked={checked} className="dt-menu-item"
                  onClick={() => setAgentStateFilter(current => current === value ? 'all' : value)}>
                  <span className="dt-menu-check">{checked && <Icon name="check" size={13} />}</span>
                  <span className="dt-menu-text">{label}</span>
                  <span className="dt-menu-count">{count}</span>
                </button>
              })}
            </div>
            {hasAnyConstraint && <div className="dt-filter-foot">
              <button type="button" className="dt-filter-reset" onClick={() => { resetFilters(); setFilterOpen(false) }}>
                {t('filterReset')}
              </button>
            </div>}
          </div>}
        </div>

        {activeFilterCount > 0 && <div className="dt-active-chips">
          {statusFilters.length > 0 && <span className="dt-filter-chip">
            <span>{t('filterChipIs', { field: t('filterStatus'), value: statusFilters.map(lane => t(`lane.${lane}`)).join('、') })}</span>
            <button type="button" className="dt-chip-x" aria-label={t('filterChipRemove', { name: t('filterStatus') })}
              onClick={() => setStatusFilters([])}><Icon name="close" size={11} /></button>
          </span>}
          {agentStateFilter !== 'all' && <span className="dt-filter-chip">
            <span>{t('filterChipIs', {
              field: t('filterAgentState'),
              value: t(agentStateFilter === 'running' ? 'filterAgentRunning' : 'filterAgentIdle'),
            })}</span>
            <button type="button" className="dt-chip-x" aria-label={t('filterChipRemove', { name: t('filterAgentState') })}
              onClick={() => setAgentStateFilter('all')}><Icon name="close" size={11} /></button>
          </span>}
          <button type="button" className="dt-chip-clear" onClick={resetFilters}>{t('filterClear')}</button>
        </div>}
      </div>

      <div className="dt-bar-right">
        <button type="button" className="dt-memory-entry" onClick={() => navigate({ page: 'memory' })}>{t('memoryPanel')}</button>
        {workingTickets.length > 0 && <button type="button" className="dt-working-chip"
          data-active={scope === 'agents' || undefined}
          title={t('activeAgentsBadge', { count: workingTickets.length })}
          onClick={() => setScope(current => current === 'agents' ? 'all' : 'agents')}>
          <AgentAvatarStack seeds={workingSeeds} size={18} max={3} />
          <span className="dt-working-chip-count">{workingTickets.length}</span>
        </button>}
        <button type="button" className="dt-icon-btn" aria-label={t('glossary')} title={t('glossary')}
          aria-haspopup="dialog" onClick={onOpenGlossary}>
          <Icon name="question" size={15} />
        </button>
      </div>
    </div>

    {state.setup.problem && <div className="dt-setup-strip" role="status">
      <Icon name="alert" size={14} />
      <span><SetupMessage problem={state.setup.problem} lead /></span>
    </div>}

    {error && data && <div className="dt-error-strip" role="alert">
      <Icon name="alert" size={14} />
      <span>{error.message}</span>
    </div>}

    <main id="dt-page" className="dt-board-viewport">
      {!data ? (
        <div className="dt-board-state">
          {error ? <>
            <Icon name="alert" size={20} />
            <p className="dt-error" role="alert">{error.message}</p>
            <Button variant="outline" size="sm" icon={<Icon name="refresh" size={14} />} onClick={() => { void reload() }}>{t('retryLoad')}</Button>
          </> : <p className="dt-hint">{t('loading')}</p>}
        </div>
      ) : <>
        {hasAnyConstraint && filteredItems.length === 0 && allItems.length > 0 && <div className="dt-filter-empty-bar">
          <span>{t('filterEmpty')}</span>
          <button type="button" className="dt-chip-clear" onClick={resetFilters}>{t('filterReset')}</button>
        </div>}
        <div className="dt-board">
          {visibleLanes.map(lane => {
            const items = byLane[lane]
            return <section key={lane} className="dt-col" data-col={lane} aria-label={t(`lane.${lane}`)}>
              <div className="dt-col-head">
                <div className="dt-col-heading">
                  <StatusIcon status={lane} size={13} />
                  <h2 className="dt-col-title">{t(`lane.${lane}`)}</h2>
                  <span className="dt-col-count">{items.length}</span>
                </div>
              </div>
              <div className="dt-col-body">
                {items.map(ticket => <BoardCard key={ticket.id} ticket={ticket}
                  selected={activePeek?.id === ticket.id} onSelect={togglePeek} />)}
              </div>
            </section>
          })}
        </div>
        {activePeek && <IssuePeek ticket={activePeek} onClose={closePeek} />}
      </>}
    </main>
  </div>
}
