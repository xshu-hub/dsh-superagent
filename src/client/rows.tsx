/** Shared read-only thread chips and automated-message run folding for the Kanban board and Ticket details. */
import { useState } from 'react'
import type { ThreadFacts } from './api.ts'
import { Icon } from './controls.tsx'
import { usePanel } from './provider.tsx'
import { errorText, localized, readableMarkers, valueLabel } from './text.ts'
import { When } from './widgets.tsx'

export function ThreadChip({ thread }: { thread: Pick<ThreadFacts, 'source' | 'facts' | 'url' | 'title'> }) {
  const { t, openSession, notify } = usePanel()
  const rawSession = thread.facts.session ? localized(t, thread.facts.session.value) : ''
  const sessionLabel = rawSession.startsWith('session-') ? rawSession.slice(0, 14) : rawSession
  const cells = <>
    <span className="dt-chip-source">{valueLabel(t, 'source', thread.source)}</span>
    {Object.entries(thread.facts).map(([id, fact]) => <span key={id} className={fact.problem ? 'dt-chip-fact dt-chip-problem'
      : 'dt-chip-fact'}>
      {fact.label && <span className="dt-chip-label">{localized(t, fact.label)}</span>}
      {id === 'session' ? sessionLabel : localized(t, fact.value)}
    </span>)}
  </>
  if (rawSession) {
    return <button type="button" className="dt-chip dt-chip-link" title={t('openRouterChat')}
      onClick={() => { openSession(rawSession).catch(error => notify(errorText(error))) }}>
      {cells}<span className="dt-chip-open"><Icon name="session" size={11} /></span>
    </button>
  }
  return thread.url ? <a className="dt-chip dt-chip-link" href={thread.url} target="_blank" rel="noopener noreferrer" title={thread.title}>
    {cells}<span className="dt-chip-open"><Icon name="external" size={11} /></span>
  </a> : <span className="dt-chip">{cells}</span>
}

type Run<I> = { item: I; earlier: I[] }
/** Group consecutive automated items from the same sender so only the newest is shown by default. */
export function automatedRuns<I>(items: I[], sender: (item: I) => string | undefined): Run<I>[] {
  const runs: Run<I>[] = []
  for (const item of items) {
    const last = runs.at(-1), from = sender(item)
    if (last && from !== undefined && sender(last.item) === from) last.earlier.push(item)
    else runs.push({ item, earlier: [] })
  }
  return runs
}

export function Earlier({ items }: { items: { id: string; at: string; preview: string }[] }) {
  const { t } = usePanel()
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  return <div>
    <button type="button" className="dt-textlink" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? t('collapse') : t('automatedEarlier', { count: items.length })}
    </button>
    {open && <ul className="dt-plain-list dt-hint">{items.map(item => <li key={item.id}><When
      at={item.at} /> · {readableMarkers(t, item.preview) || t('empty')}</li>)}</ul>}
  </div>
}
