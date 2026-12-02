/** Root single-layer 3-Tab shell: slim 48px bar (`Task Board` | `Project Memory` | `Personal Profile`), Glossary modal, and views. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { usePoll } from './api.ts'
import { TaskWorkbench, type BoardFilter } from './board.tsx'
import { Button, Dot, Icon, Modal, type IconName } from './controls.tsx'
import { GLOSSARY, GLOSSARY_VALUES, en, zh, type DshSuperagentKey } from './locales.ts'
import { loadMemories, MemoryApiError, type MemoryEntry, type MemoryWorkspace } from './memory-api.ts'
import { MemoryPanel } from './memory-panel.tsx'
import { PanelProvider, usePanel, usePanelData } from './provider.tsx'
import { HOME, initialLocation, remember, routeLabel, type PrimaryTab, type Route } from './route.ts'
import type { T } from './text.ts'

export interface AppProps {
  currentWorkspace?: string | null
  workspaces?: readonly { workspaceId: string; path: string }[]
  t: T
  openSession: (sessionId: string) => Promise<void>
}

function Glossary({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = usePanel()
  const chinese = t('lang') === 'zh'
  const [own, other] = chinese ? [zh, en] : [en, zh]
  const heading = (group: keyof typeof GLOSSARY) => t(`glossaryGroup.${group}`)
  return <Modal className="dt-glossary-modal" open={open} onClose={onClose} title={t('glossary')} closeLabel={t('close')}
    description={t('glossaryIntro')} footer={<Button variant="primary" onClick={onClose}>{t('close')}</Button>}>
    <div>
      <table className="dt-glossary">
        <thead><tr>
          <th>{t(chinese ? 'glossaryChinese' : 'glossaryEnglish')}</th><th>{t(chinese ? 'glossaryEnglish' : 'glossaryChinese')}</th>
          <th>{t('glossaryMeaning')}</th>
        </tr></thead>
        {Object.entries(GLOSSARY).map(([group, keys]) => <tbody key={group}>
          <tr><th colSpan={3} scope="rowgroup" className="dt-glossary-group">{heading(group as keyof typeof GLOSSARY)}</th></tr>
          {keys.map(key => <tr key={key}><td>{own[`term.${key}`]}</td><td>{other[`term.${key}`]}</td><td>{own[`meaning.${key}`]}</td></tr>)}
        </tbody>)}
      </table>
      <p className="dt-legend-title">{t('legendTitle')}</p>
      <ul className="dt-legend">{(['done', 'ongoing', 'warning', 'error', 'idle'] as const).map(state => <li key={state}>
        <Dot state={state} /><span>{t(`legend.${state}`)}</span>
      </li>)}</ul>
      <dl className="dt-values">{Object.entries(GLOSSARY_VALUES).map(([group, values]) => <div key={group} style={{ display: 'contents' }}>
        <dt>{own[`term.${group}` as DshSuperagentKey]}</dt>
        <dd>{values.map(key => `${own[key]} ${other[key]}`).join(' · ')}</dd>
      </div>)}</dl>
    </div>
  </Modal>
}

function Pages({ route, currentWorkspace, workspaces = [] }: { route: Route } & Pick<AppProps, 'currentWorkspace' | 'workspaces'>) {
  const { t, call, navigate } = usePanel()
  const { state, error, reload } = usePanelData()
  const [glossary, setGlossary] = useState(false)
  const [boardFilter, setBoardFilter] = useState<BoardFilter>('all')
  const [boardSearch, setBoardSearch] = useState('')
  const [chosenWorkspace, setChosenWorkspace] = useState<string | null>(null)

  const { data: ticketPage, error: ticketsError, reload: reloadTickets } = usePoll(
    () => call('GET tickets', { query: { state: 'all', limit: 500 } }),
    [],
  )
  const allItems = useMemo(() => ticketPage?.items ?? [], [ticketPage])
  const workingCount = useMemo(() => allItems.filter(item => item.activity.spinning).length, [allItems])
  const blockedCount = useMemo(() => allItems.filter(item => item.lane === 'blocked').length, [allItems])

  const [memEntries, setMemEntries] = useState<MemoryEntry[]>([])
  const [memProjectPath, setMemProjectPath] = useState<string | null>(null)
  const [memWorkspaces, setMemWorkspaces] = useState<MemoryWorkspace[]>([])
  const [memLoading, setMemLoading] = useState(true)
  const [memError, setMemError] = useState<Error | null>(null)
  const memAbort = useRef<AbortController | null>(null)

  const workerDirs = useMemo(() => new Set(allItems.map(item => item.directory).filter(Boolean)), [allItems])
  const cleanWorkspaces = useMemo<readonly MemoryWorkspace[]>(() => {
    if (memWorkspaces.length > 0) return memWorkspaces
    return workspaces.filter(w => !workerDirs.has(w.path))
  }, [memWorkspaces, workspaces, workerDirs])

  const activeWorkspaceId = useMemo(() => {
    if (chosenWorkspace && (!cleanWorkspaces.length || cleanWorkspaces.some(w => w.workspaceId === chosenWorkspace))) return chosenWorkspace
    if (currentWorkspace && (!cleanWorkspaces.length || cleanWorkspaces.some(w => w.workspaceId === currentWorkspace))) return currentWorkspace
    return cleanWorkspaces[0]?.workspaceId ?? currentWorkspace ?? null
  }, [chosenWorkspace, currentWorkspace, cleanWorkspaces])

  const reloadMemories = useCallback(async () => {
    memAbort.current?.abort()
    const controller = new AbortController()
    memAbort.current = controller
    setMemLoading(true)
    setMemError(null)
    try {
      const snapshot = await loadMemories(activeWorkspaceId, controller.signal)
      if (controller.signal.aborted) return
      setMemEntries(snapshot.entries)
      setMemProjectPath(snapshot.project)
      if (Array.isArray(snapshot.workspaces)) setMemWorkspaces(snapshot.workspaces)
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
      // Silently tolerate 404 when running against minimal mock servers without /memory, otherwise surface in memory tabs.
      if (err instanceof MemoryApiError && err.status === 404 && !activeWorkspaceId) {
        setMemEntries([])
        setMemError(null)
      } else {
        setMemError(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      if (!controller.signal.aborted) setMemLoading(false)
    }
  }, [activeWorkspaceId])

  useEffect(() => {
    void reloadMemories()
    return () => { memAbort.current?.abort() }
  }, [reloadMemories])

  const projectCount = useMemo(
    () => memEntries.filter(entry => entry.scope === 'project' && entry.basis !== 'paused').length,
    [memEntries],
  )
  const personalCount = useMemo(
    () => memEntries.filter(entry => entry.scope === 'personal' && entry.basis !== 'paused').length,
    [memEntries],
  )
  const appliedMemories = useMemo(
    () => memEntries.filter(entry => entry.effective),
    [memEntries],
  )

  const tabs: readonly { id: PrimaryTab; icon: IconName; label: string; count: number }[] = [
    { id: 'board', icon: 'board', label: t('tabBoard'), count: allItems.length },
    { id: 'project', icon: 'folder', label: t('tabProjectMemory'), count: projectCount },
    { id: 'personal', icon: 'user', label: t('tabPersonalProfile'), count: personalCount },
  ]

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    navigate({ page: tabs[next]!.id })
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus()
  }

  return <div className="dt-shell">
    <header className="dt-board-bar">
      <nav className="dt-tabs" role="tablist" aria-label={t('tabNavAria')}>
        {tabs.map((tab, index) => {
          const selected = route.page === tab.id
          return <button key={tab.id} type="button" role="tab" className="dt-tab"
            aria-selected={selected} tabIndex={selected ? 0 : -1}
            onClick={() => navigate({ page: tab.id })}
            onKeyDown={event => onTabKeyDown(event, index)}>
            <Icon name={tab.icon} size={14} />
            <span>{tab.label}</span>
            <span className="dt-tab-count">{tab.count}</span>
          </button>
        })}
      </nav>

      <div className="dt-bar-right">
        {route.page === 'board' && <>
          <div className="dt-filter-pills">
            <button type="button" className="dt-fchip" aria-pressed={boardFilter === 'all'}
              onClick={() => setBoardFilter('all')}>{t('boardFilterAll')} {allItems.length}</button>
            <button type="button" className="dt-fchip" aria-pressed={boardFilter === 'working'}
              onClick={() => setBoardFilter(cur => cur === 'working' ? 'all' : 'working')}>{t('boardFilterWorking')} {workingCount}</button>
            <button type="button" className="dt-fchip" aria-pressed={boardFilter === 'blocked'}
              onClick={() => setBoardFilter(cur => cur === 'blocked' ? 'all' : 'blocked')}>
              {blockedCount > 0 && <span className="dt-fchip-dot" aria-hidden="true" />}
              <span>{t('boardFilterBlocked')} {blockedCount}</span>
            </button>
          </div>
          <input type="search" className="dt-board-search" value={boardSearch}
            placeholder={t('boardSearchPlaceholder')} aria-label={t('boardSearchPlaceholder')}
            onChange={event => setBoardSearch(event.target.value)} />
        </>}
        <button type="button" className="dt-icon-btn" aria-label={t('glossary')} title={t('glossary')}
          aria-haspopup="dialog" onClick={() => setGlossary(true)}>
          <Icon name="question" size={15} />
        </button>
      </div>
    </header>

    {route.page === 'project' || route.page === 'personal' ? (
      <MemoryPanel scope={route.page} workspaceId={activeWorkspaceId} currentWorkspace={currentWorkspace}
        workspaces={cleanWorkspaces} onSelectWorkspace={setChosenWorkspace}
        onOpenProjectTab={() => navigate({ page: 'project' })}
        entries={memEntries} projectPath={memProjectPath} loading={memLoading} loadError={memError}
        onReload={reloadMemories} />
    ) : !state ? (
      <div className="dt-board-state">
        {error ? <>
          <Icon name="alert" size={20} />
          <p className="dt-error" role="alert">{error.message}</p>
          <Button variant="outline" size="sm" icon={<Icon name="refresh" size={14} />}
            onClick={() => { void reload(); void reloadTickets(); void reloadMemories() }}>{t('retryLoad')}</Button>
        </> : <p className="dt-hint">{t('loading')}</p>}
      </div>
    ) : <>
      {error && <div className="dt-error-strip" role="status"><Icon name="alert" size={14} /><span>{error.message}</span></div>}
      <TaskWorkbench state={state} items={allItems} loaded={ticketPage !== undefined} error={ticketsError}
        reload={reloadTickets} filter={boardFilter} search={boardSearch}
        onResetFilters={() => { setBoardFilter('all'); setBoardSearch('') }}
        appliedMemories={appliedMemories} onOpenProjectMemory={() => navigate({ page: 'project' })} />
    </>}
    <Glossary open={glossary} onClose={() => setGlossary(false)} />
  </div>
}

/** Root task and memory panel component managing single-layer Tab routing and shared panel state. */
export function App({ t, openSession, currentWorkspace, workspaces }: AppProps) {
  const [location, setLocation] = useState(initialLocation)
  useEffect(() => { remember(location) }, [location])
  const navigate = useCallback((route: Route, replace = false) => setLocation(current => ({
    route,
    stack: replace ? current.stack : [...current.stack, current.route].slice(-20),
  })), [])
  const back = useCallback(() => setLocation(current => ({
    route: current.stack.at(-1) ?? HOME,
    stack: current.stack.slice(0, -1),
  })), [])
  return <PanelProvider t={t} openSession={openSession} navigate={navigate} back={back} backLabel={routeLabel(t, location.stack.at(-1) ?? HOME)}>
    <Pages route={location.route} currentWorkspace={currentWorkspace} workspaces={workspaces} />
  </PanelProvider>
}
