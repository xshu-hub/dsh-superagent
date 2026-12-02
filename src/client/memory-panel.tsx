/** Single-scope Project Memory / Personal Profile tab view with quick-add, inline edit, evidence quotes, and learning toggle. */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button, Icon } from './controls.tsx'
import {
  changeMemory,
  createMemory,
  loadEvidence,
  loadMemories,
  MemoryApiError,
  toggleMemoryLearning,
  type MemoryEntry,
  type MemoryWorkspace,
} from './memory-api.ts'
import { usePanel } from './provider.tsx'

export interface MemoryPanelProps {
  scope: 'project' | 'personal'
  workspaceId: string | null
  currentWorkspace?: string | null
  workspaces?: readonly MemoryWorkspace[]
  onSelectWorkspace?: (workspaceId: string) => void
  onOpenProjectTab?: () => void
  /** Optional lifted snapshot from App so tab badges and views stay synchronized without duplicate fetches. */
  entries?: readonly MemoryEntry[]
  projectPath?: string | null
  loading?: boolean
  loadError?: MemoryApiError | Error | null
  onReload?: () => Promise<void>
}

interface EvidenceState {
  status: 'loading' | 'ready' | 'unavailable' | 'error'
  excerpt: string
  options: string
  error?: string
}

interface PendingOp {
  id: string
  reviewed: MemoryEntry
}

const MAX_VALUE_LENGTH = 320
const SENSITIVE_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|token|password|secret|密码|密钥)\s*[:=：]\s*\S+|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{10,}/i

const PROJECT_DIMS = ['project_experience', 'report_style', 'diff_policy', 'discussion_tool'] as const
const PERSONAL_DIMS = ['background', 'report_style', 'diff_policy', 'discussion_tool'] as const

const entryId = (entry: Pick<MemoryEntry, 'scope' | 'dimension' | 'condition'>) =>
  `${entry.scope}::${entry.dimension}::${entry.condition}`
const evidenceId = (session: string, message: string) => `${session}::${message}`
const isManual = (session: string) => session.startsWith('memory-panel:')
const shortPath = (path: string) => path.split(/[\\/]+/).filter(Boolean).slice(-2).join(' / ') || path

function conditionIsPrefix(condition: string, value: string): boolean {
  if (!condition || condition === 'default') return false
  const clean = condition.replace(/\s+#\d+$/, '').trim()
  return Boolean(clean && value.replace(/\s+/g, ' ').startsWith(clean))
}

export function MemoryPanel({
  scope,
  workspaceId,
  currentWorkspace,
  workspaces = [],
  onSelectWorkspace,
  onOpenProjectTab,
  entries: liftedEntries,
  projectPath: liftedProjectPath,
  loading: liftedLoading,
  loadError: liftedError,
  onReload,
}: MemoryPanelProps) {
  const { t, openSession, notify } = usePanel()
  const controlled = liftedEntries !== undefined

  const [localEntries, setLocalEntries] = useState<MemoryEntry[]>([])
  const [localProjectPath, setLocalProjectPath] = useState<string | null>(null)
  const [localWorkspaces, setLocalWorkspaces] = useState<MemoryWorkspace[]>([])
  const [localLoading, setLocalLoading] = useState(!controlled)
  const [localError, setLocalError] = useState<Error | null>(null)

  const listAbort = useRef<AbortController | null>(null)
  const evidenceAborts = useRef<Map<string, AbortController>>(new Map())

  const fetchLocal = useCallback(async () => {
    listAbort.current?.abort()
    const controller = new AbortController()
    listAbort.current = controller
    setLocalLoading(true)
    setLocalError(null)
    try {
      const snapshot = await loadMemories(workspaceId, controller.signal)
      if (controller.signal.aborted) return
      setLocalEntries(snapshot.entries)
      setLocalProjectPath(snapshot.project)
      setLocalWorkspaces(snapshot.workspaces ?? [])
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
      setLocalError(error instanceof Error ? error : new Error(String(error)))
    } finally {
      if (!controller.signal.aborted) setLocalLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    if (controlled) return
    void fetchLocal()
    return () => { listAbort.current?.abort() }
  }, [controlled, fetchLocal])

  const reload = useCallback(async () => {
    if (onReload) await onReload()
    else await fetchLocal()
  }, [onReload, fetchLocal])

  const entries = controlled ? liftedEntries : localEntries
  const projectPath = controlled ? (liftedProjectPath ?? null) : localProjectPath
  const loading = controlled ? Boolean(liftedLoading) : localLoading
  const loadError = controlled ? (liftedError ?? null) : localError
  const repoOptions = workspaces.length > 0 ? workspaces : localWorkspaces

  const dims = scope === 'project' ? PROJECT_DIMS : PERSONAL_DIMS
  const [addDim, setAddDim] = useState<string>(dims[0])
  const [addCond, setAddCond] = useState('')
  const [addValue, setAddValue] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [evidenceMap, setEvidenceMap] = useState<Record<string, EvidenceState>>({})
  const evidenceRef = useRef<Record<string, EvidenceState>>({})
  evidenceRef.current = evidenceMap

  const [editing, setEditing] = useState<PendingOp | null>(null)
  const [draft, setDraft] = useState('')
  const [editError, setEditError] = useState<{ message: string; conflict?: boolean } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [deleting, setDeleting] = useState<PendingOp | null>(null)
  const [deleteError, setDeleteError] = useState<{ message: string; conflict?: boolean } | null>(null)

  const [confirmPause, setConfirmPause] = useState(false)
  const [togglingLearn, setTogglingLearn] = useState(false)

  useEffect(() => {
    setAddDim(scope === 'project' ? PROJECT_DIMS[0] : PERSONAL_DIMS[0])
    setAddError(null)
    setConfirmPause(false)
    setEditing(null)
    setDeleting(null)
    setEditError(null)
    setDeleteError(null)
  }, [scope])

  const prevWorkspace = useRef(workspaceId)
  useEffect(() => {
    if (prevWorkspace.current !== workspaceId) {
      prevWorkspace.current = workspaceId
      setEditing(null)
      setDeleting(null)
      setEditError(null)
      setDeleteError(null)
      setEvidenceMap({})
      for (const controller of evidenceAborts.current.values()) controller.abort()
      evidenceAborts.current.clear()
    }
  }, [workspaceId])

  useEffect(() => () => {
    for (const controller of evidenceAborts.current.values()) controller.abort()
    evidenceAborts.current.clear()
  }, [])

  const formatError = useCallback((error: unknown): { message: string; conflict?: boolean } => {
    if (error instanceof MemoryApiError) {
      if (error.status === 409) return { message: t('memoryErrConflict'), conflict: true }
      if (/credentials/i.test(error.message)) return { message: t('memoryErrSensitive') }
      if (/paused/i.test(error.message)) return { message: t('memoryErrPaused') }
      return { message: error.message }
    }
    return { message: error instanceof Error ? error.message : String(error) }
  }, [t])

  const fetchEvidence = useCallback(async (session: string, message: string) => {
    if (isManual(session)) return
    const key = evidenceId(session, message)
    if (evidenceAborts.current.has(key)) return
    const existing = evidenceRef.current[key]
    if (existing && existing.status !== 'error') return
    const controller = new AbortController()
    evidenceAborts.current.set(key, controller)
    setEvidenceMap(prev => ({ ...prev, [key]: { status: 'loading', excerpt: '', options: '' } }))
    try {
      const data = await loadEvidence(workspaceId, session, message, controller.signal)
      if (controller.signal.aborted) return
      const excerpt = data.excerpt.trim()
      const options = data.options.trim()
      setEvidenceMap(prev => ({
        ...prev,
        [key]: { status: excerpt || options ? 'ready' : 'unavailable', excerpt, options },
      }))
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
      if (error instanceof MemoryApiError && error.status === 404) {
        setEvidenceMap(prev => ({ ...prev, [key]: { status: 'unavailable', excerpt: '', options: '' } }))
      } else {
        setEvidenceMap(prev => ({ ...prev, [key]: { status: 'error', excerpt: '', options: '', error: formatError(error).message } }))
      }
    } finally {
      if (evidenceAborts.current.get(key) === controller) evidenceAborts.current.delete(key)
    }
  }, [workspaceId, formatError])

  const toggleQuote = useCallback((entry: MemoryEntry) => {
    const id = entryId(entry)
    const next = !expanded[id]
    setExpanded(prev => ({ ...prev, [id]: next }))
    if (next) {
      for (const source of entry.sources) {
        if (!isManual(source.session)) void fetchEvidence(source.session, source.message)
      }
    }
  }, [expanded, fetchEvidence])

  const liveMap = useMemo(() => {
    const map = new Map<string, MemoryEntry>()
    for (const item of entries) map.set(entryId(item), item)
    return map
  }, [entries])

  const scopeEntries = useMemo(() => {
    const filtered = entries.filter(item => item.scope === scope)
    const pending = editing?.reviewed ?? deleting?.reviewed
    if (pending && pending.scope === scope && !liveMap.has(entryId(pending))) return [...filtered, pending]
    return filtered
  }, [entries, scope, editing, deleting, liveMap])

  const pausedDims = useMemo(() => scopeEntries.filter(item => item.basis === 'paused'), [scopeEntries])
  const candidates = useMemo(() => scopeEntries.filter(item => item.basis === 'candidate'), [scopeEntries])

  const personalSlots = useMemo(() => {
    const set = new Set<string>()
    for (const item of entries) {
      if (item.scope === 'personal' && (item.basis === 'explicit' || item.basis === 'inferred')) {
        set.add(`${item.dimension}::${item.condition}`)
      }
    }
    return set
  }, [entries])

  const projectSlots = useMemo(() => {
    const set = new Set<string>()
    for (const item of entries) {
      if (item.scope === 'project' && (item.basis === 'explicit' || item.basis === 'inferred')) {
        set.add(`${item.dimension}::${item.condition}`)
      }
    }
    return set
  }, [entries])

  const rules = useMemo(() => {
    const pendingId = editing?.id ?? deleting?.id
    const q = query.trim().toLowerCase()
    return scopeEntries
      .filter(item => item.basis !== 'paused' && item.basis !== 'candidate')
      .filter(item => {
        if (pendingId && entryId(item) === pendingId) return true
        if (!q) return true
        const parts = [item.value, item.condition]
        for (const source of item.sources) {
          const ev = evidenceMap[evidenceId(source.session, source.message)]
          if (ev?.excerpt) parts.push(ev.excerpt)
          if (ev?.options) parts.push(ev.options)
        }
        return parts.some(part => part.toLowerCase().includes(q))
      })
  }, [scopeEntries, editing, deleting, query, evidenceMap])

  const dimLabel = (dim: string) => {
    if (dim === 'project_experience') return t('memoryDimProjectExperience')
    if (dim === 'background') return t('memoryDimBackground')
    if (dim === 'report_style') return t('memoryDimReportStyle')
    if (dim === 'diff_policy') return t('memoryDimDiffPolicy')
    if (dim === 'discussion_tool') return t('memoryDimDiscussionTool')
    return dim
  }

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = addValue.trim()
    if (!trimmed) { setAddError(t('memoryErrEmpty')); return }
    if (trimmed.length > MAX_VALUE_LENGTH) { setAddError(t('memoryErrTooLong')); return }
    if (SENSITIVE_PATTERN.test(trimmed) || SENSITIVE_PATTERN.test(addCond)) { setAddError(t('memoryErrSensitive')); return }
    setAdding(true)
    setAddError(null)
    try {
      await createMemory({
        workspaceId: scope === 'project' ? workspaceId : null,
        scope,
        dimension: addDim as MemoryEntry['dimension'],
        condition: addCond.trim() || undefined,
        value: trimmed,
      })
      setAddValue('')
      setAddCond('')
      notify(t('memorySavedNotice'))
      await reload()
    } catch (error) {
      setAddError(formatError(error).message)
    } finally {
      setAdding(false)
    }
  }

  const submitEdit = async () => {
    if (!editing) return
    const trimmed = draft.trim()
    if (!trimmed) { setEditError({ message: t('memoryErrEmpty') }); return }
    if (trimmed.length > MAX_VALUE_LENGTH) { setEditError({ message: t('memoryErrTooLong') }); return }
    if (SENSITIVE_PATTERN.test(trimmed)) { setEditError({ message: t('memoryErrSensitive') }); return }
    setBusyId(editing.id)
    setEditError(null)
    try {
      await changeMemory(workspaceId, editing.reviewed, 'correct', trimmed)
      setEditing(null)
      setDraft('')
      notify(t('memorySavedNotice'))
      await reload()
    } catch (error) {
      setEditError(formatError(error))
    } finally {
      setBusyId(null)
    }
  }

  const submitDelete = async () => {
    if (!deleting) return
    setBusyId(deleting.id)
    setDeleteError(null)
    try {
      await changeMemory(workspaceId, deleting.reviewed, 'forget')
      setDeleting(null)
      notify(t('memoryDeletedNotice'))
      await reload()
    } catch (error) {
      setDeleteError(formatError(error))
    } finally {
      setBusyId(null)
    }
  }

  const handleCandidate = async (entry: MemoryEntry, accept: boolean) => {
    const id = entryId(entry)
    setBusyId(id)
    try {
      await changeMemory(workspaceId, entry, accept ? 'correct' : 'forget', accept ? entry.value : undefined)
      notify(t(accept ? 'memorySavedNotice' : 'memoryDeletedNotice'))
      await reload()
    } catch (error) {
      notify(formatError(error).message)
    } finally {
      setBusyId(null)
    }
  }

  const handleLearning = async (operation: 'pause' | 'resume') => {
    setTogglingLearn(true)
    try {
      await toggleMemoryLearning({
        workspaceId: scope === 'project' ? workspaceId : null,
        scope,
        operation,
      })
      setConfirmPause(false)
      notify(t(operation === 'pause' ? 'memoryPausedNotice' : 'memoryResumedNotice'))
      await reload()
    } catch (error) {
      notify(formatError(error).message)
    } finally {
      setTogglingLearn(false)
    }
  }

  if (loadError instanceof MemoryApiError && loadError.status === 403) {
    return <div className="dt-mem-page"><div className="dt-mem-col"><div className="dt-mem-empty" role="alert">
      <Icon name="shield" size={18} />
      <h2>{t('memoryForbiddenTitle')}</h2>
      <p className="dt-hint">{t('memoryForbiddenDesc')}</p>
    </div></div></div>
  }

  const missingProject = scope === 'project' && (!workspaceId || (!projectPath && repoOptions.length === 0))

  return <div className="dt-mem-page">
    <div className="dt-mem-col">
      <div className="dt-mem-head">
        <div className="dt-mem-head-main">
          {scope === 'project' ? <>
            <div className="dt-mem-repo-row">
              {repoOptions.length > 0 && onSelectWorkspace ? <label className="dt-repo-select">
                <Icon name="folder" size={14} />
                <select aria-label={t('memoryWorkspace')} value={workspaceId ?? ''} onChange={e => onSelectWorkspace(e.target.value)}>
                  {repoOptions.map(w => <option key={w.workspaceId} value={w.workspaceId} title={w.path}>{shortPath(w.path)}</option>)}
                </select>
                <Icon name="chevron-down" size={12} />
              </label> : projectPath ? <span className="dt-repo-static"><Icon name="folder" size={14} /><span>{shortPath(projectPath)}</span></span> : null}
              {workspaceId && currentWorkspace && workspaceId === currentWorkspace &&
                <span className="dt-mem-tag dt-mem-tag-brand">{t('memoryCurrentWorkspace')}</span>}
            </div>
            <p className="dt-hint">{t('memoryProjectSub')}</p>
          </> : <>
            <h2 className="dt-mem-h2">{t('memoryPersonalTitle')}</h2>
            <p className="dt-hint">{t('memoryPersonalSub')}</p>
          </>}
        </div>

        <div className="dt-mem-head-actions">
          {!missingProject && (pausedDims.length > 0 ? (
            <Button variant="outline" size="sm" disabled={togglingLearn} onClick={() => { void handleLearning('resume') }}>
              {t('memoryResumeBtn')}
            </Button>
          ) : (
            <button type="button" className="dt-learn-pill" aria-pressed={true} disabled={togglingLearn}
              onClick={() => setConfirmPause(open => !open)}>
              <span className="dt-learn-dot" aria-hidden="true" />
              <span>{t('memoryLearnActive')}</span>
            </button>
          ))}
          <Button variant="outline" size="sm" icon={<Icon name="refresh" size={13} />} disabled={loading}
            onClick={() => { void reload() }}>{t('memoryRefresh')}</Button>
        </div>
      </div>

      {confirmPause && <div className="dt-mem-warn" role="region" aria-label={t('memoryConfirmPause')}>
        <span>{t('memoryPausePrompt')}</span>
        <div className="dt-actions">
          <Button variant="outline" size="sm" onClick={() => setConfirmPause(false)}>{t('memoryCancel')}</Button>
          <Button variant="primary" size="sm" disabled={togglingLearn} onClick={() => { void handleLearning('pause') }}>{t('memoryConfirmPause')}</Button>
        </div>
      </div>}

      {loadError && <div className="dt-error-strip" role="alert"><Icon name="alert" size={14} /><span>{formatError(loadError).message}</span></div>}

      {missingProject ? <div className="dt-mem-empty">
        <Icon name="folder" size={18} />
        <p className="dt-hint">{t('memoryNoWorkspace')}</p>
      </div> : <>
        <form className="dt-mem-add" onSubmit={event => { void handleAdd(event) }}>
          <select className="dt-mem-dim-select" aria-label={t('memoryDimProjectExperience')} value={addDim} onChange={e => setAddDim(e.target.value)}>
            {dims.map(dim => <option key={dim} value={dim}>{dimLabel(dim)}</option>)}
          </select>
          <input className="dt-mem-cond-input" type="text" maxLength={120} value={addCond}
            placeholder={t('memoryCondPlaceholder')} aria-label={t('memoryCondPlaceholder')}
            onChange={e => { setAddCond(e.target.value); if (addError) setAddError(null) }} />
          <input className="dt-mem-value-input" type="text" maxLength={MAX_VALUE_LENGTH} value={addValue}
            placeholder={t(scope === 'project' ? 'memoryAddProjectPlaceholder' : 'memoryAddPersonalPlaceholder')}
            aria-label={t(scope === 'project' ? 'memoryAddProjectPlaceholder' : 'memoryAddPersonalPlaceholder')}
            onChange={e => { setAddValue(e.target.value); if (addError) setAddError(null) }} />
          <Button type="submit" variant="primary" size="sm" disabled={adding} icon={<Icon name="plus" size={13} />}>{t('memoryAddBtn')}</Button>
        </form>
        {addError && <p className="dt-error" role="alert">{addError}</p>}

        {candidates.map(entry => {
          const id = entryId(entry)
          return <div key={id} className="dt-cand-banner" role="region">
            <span className="dt-cand-text">{t('memoryCandidateLead', { value: entry.value })}</span>
            <div className="dt-actions">
              <Button variant="primary" size="sm" disabled={busyId === id} onClick={() => { void handleCandidate(entry, true) }}>
                {t('memoryAcceptCandidate')}
              </Button>
              <Button variant="outline" size="sm" disabled={busyId === id} onClick={() => { void handleCandidate(entry, false) }}>
                {t('memoryIgnoreCandidate')}
              </Button>
            </div>
          </div>
        })}

        {(rules.length > 1 || query.trim()) && <div className="dt-mem-search-row">
          <Icon name="search" size={13} />
          <input className="dt-mem-search" type="search" value={query} placeholder={t('memorySearchPlaceholder')}
            aria-label={t('memorySearchPlaceholder')} onChange={e => setQuery(e.target.value)} />
          {query && <button type="button" className="dt-chip-clear" onClick={() => setQuery('')}>{t('memoryClearSearch')}</button>}
        </div>}

        {loading && entries.length === 0 ? <p className="dt-hint">{t('loading')}</p> : rules.length === 0 ? (
          <div className="dt-mem-empty">
            <p className="dt-hint">{query.trim() ? t('memoryEmptyFiltered') : t(scope === 'project' ? 'memoryEmptyProject' : 'memoryEmptyPersonal')}</p>
            {query.trim() && <Button variant="outline" size="sm" onClick={() => setQuery('')}>{t('memoryClearSearch')}</Button>}
          </div>
        ) : <div className="dt-mem-list">
          {rules.map(entry => {
            const id = entryId(entry)
            const isEditing = editing?.id === id
            const isDeleting = deleting?.id === id
            const reviewed = isEditing ? editing.reviewed : isDeleting ? deleting.reviewed : entry
            const live = liveMap.get(id)
            const stale = (isEditing || isDeleting) && (!live || live.version !== reviewed.version)
            const chatSources = entry.sources.filter(source => !isManual(source.session))
            const latestDay = entry.sources.at(-1)?.day ?? ''
            const isExpanded = Boolean(expanded[id])
            const slotKey = `${entry.dimension}::${entry.condition}`
            const overridesPersonal = scope === 'project' && personalSlots.has(slotKey)
            const overriddenByProject = scope === 'personal' && !entry.effective && projectSlots.has(slotKey)
            const showCond = entry.condition === 'default' || !conditionIsPrefix(entry.condition, entry.value)
            const quoteDomId = `dt-ev-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`

            return <article key={id} className={isEditing ? 'dt-mem-card dt-mem-card-editing' : 'dt-mem-card'}
              data-muted={overriddenByProject || undefined}>
              {isEditing ? <div className="dt-mem-editor" onKeyDown={e => {
                if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); setEditError(null) }
                else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submitEdit() }
              }}>
                <span className="dt-mem-edit-label">{t('memoryEditingLabel')}</span>
                {stale && <p className="dt-mem-stale" role="status">{t('memoryStaleNotice')}</p>}
                <textarea className="dt-mem-textarea" value={draft} maxLength={MAX_VALUE_LENGTH} autoFocus
                  aria-label={t('memoryEditingLabel')}
                  onChange={e => { setDraft(e.target.value); if (editError) setEditError(null) }} />
                {editError && <div className="dt-mem-inline-err" role="alert">
                  <span>{editError.message}</span>
                  {editError.conflict && <Button variant="outline" size="sm" onClick={() => { setEditing(null); setEditError(null); void reload() }}>
                    {t('memoryReloadLatest')}
                  </Button>}
                </div>}
                <div className="dt-mem-edit-foot">
                  <span className="dt-hint">{t('memoryEditHint')}</span>
                  <div className="dt-actions">
                    <Button variant="outline" size="sm" onClick={() => { setEditing(null); setEditError(null) }}>{t('memoryCancel')}</Button>
                    <Button variant="primary" size="sm" disabled={busyId === id} onClick={() => { void submitEdit() }}>{t('memorySave')}</Button>
                  </div>
                </div>
              </div> : <>
                <div className="dt-mem-top">
                  <p className="dt-mem-value">{entry.value}</p>
                  {!isDeleting && <div className="dt-mem-ops">
                    <button type="button" className="dt-op-btn" onClick={() => {
                      setDeleting(null); setDeleteError(null); setEditError(null)
                      setEditing({ id, reviewed: entry }); setDraft(entry.value)
                    }}>{t('memoryEdit')}</button>
                    <button type="button" className="dt-op-btn dt-op-del" onClick={() => {
                      setEditing(null); setEditError(null); setDeleteError(null)
                      setDeleting({ id, reviewed: entry })
                    }}>{t('memoryDelete')}</button>
                  </div>}
                </div>

                <div className="dt-mem-meta">
                  {showCond && <span className="dt-mem-tag">
                    {entry.condition === 'default' ? t('memoryCondDefault') : t('memoryCondWhen', { cond: entry.condition })}
                  </span>}
                  {overridesPersonal && <span className="dt-mem-tag dt-mem-tag-ok">{t('memoryOverridesPersonal')}</span>}
                  {overriddenByProject && <>
                    <span className="dt-mem-tag">{t('memoryOverriddenByProject')}</span>
                    {onOpenProjectTab && <button type="button" className="dt-textlink" onClick={onOpenProjectTab}>{t('memoryViewProjectRule')}</button>}
                  </>}
                  {chatSources.length > 0 ? (
                    <button type="button" className="dt-textlink" aria-expanded={isExpanded} aria-controls={quoteDomId}
                      onClick={() => toggleQuote(entry)}>
                      ↗ {t('memorySourceChat', { day: latestDay })}
                    </button>
                  ) : (
                    <span className="dt-mem-source-muted">
                      {latestDay ? t('memorySourceManual', { day: latestDay }) : t('memorySourceManualShort')}
                    </span>
                  )}
                </div>

                {isDeleting && <div className="dt-mem-confirm" role="region" aria-label={t('memoryDelete')}>
                  <div className="dt-mem-confirm-text">
                    <span>{t('memoryDeletePrompt')}</span>
                    {stale && <p className="dt-mem-stale" role="status">{t('memoryStaleNotice')}</p>}
                    {deleteError && <div className="dt-mem-inline-err" role="alert">
                      <span>{deleteError.message}</span>
                      {deleteError.conflict && <Button variant="outline" size="sm" onClick={() => { setDeleting(null); setDeleteError(null); void reload() }}>
                        {t('memoryReloadLatest')}
                      </Button>}
                    </div>}
                  </div>
                  <div className="dt-actions">
                    <Button variant="outline" size="sm" disabled={busyId === id} onClick={() => { setDeleting(null); setDeleteError(null) }}>
                      {t('memoryKeep')}
                    </Button>
                    <Button variant="primary" size="sm" disabled={busyId === id} onClick={() => { void submitDelete() }}>
                      {t('memoryConfirmDelete')}
                    </Button>
                  </div>
                </div>}

                {isExpanded && chatSources.length > 0 && <div id={quoteDomId} className="dt-mem-quotes">
                  {chatSources.map(source => {
                    const key = evidenceId(source.session, source.message)
                    const ev = evidenceMap[key]
                    return <div key={key} className="dt-mem-quote-box">
                      <div className="dt-mem-quote-head">
                        <span>{t('memoryQuoteLabel')} · {source.day}</span>
                        <button type="button" className="dt-textlink" onClick={() => {
                          openSession(source.session).catch(err => notify(err instanceof Error ? err.message : String(err)))
                        }}>{t('memoryOpenSourceSession')} ↗</button>
                      </div>
                      {!ev || ev.status === 'loading' ? <p className="dt-hint">{t('memoryEvidenceLoading')}</p>
                        : ev.status === 'error' ? <p className="dt-error">{ev.error}</p>
                        : ev.status === 'unavailable' ? <p className="dt-hint">{t('memoryEvidenceUnavailable')}</p>
                        : <>
                          {ev.options && <blockquote className="dt-mem-quote"><strong>{t('memoryQuoteOptionsLabel')}：</strong>{ev.options}</blockquote>}
                          {ev.excerpt && <blockquote className="dt-mem-quote">{ev.excerpt}</blockquote>}
                        </>}
                    </div>
                  })}
                </div>}
              </>}
            </article>
          })}
        </div>}
      </>}
    </div>
  </div>
}
