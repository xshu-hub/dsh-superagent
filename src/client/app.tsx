/** Root read-only Kanban shell: full-height Multica-style Board workspace, Glossary modal, and Ticket detail route. */
import { useCallback, useEffect, useState } from 'react'
import { TaskWorkbench } from './board.tsx'
import { Button, Dot, Icon, Modal } from './controls.tsx'
import { GLOSSARY, GLOSSARY_VALUES, en, zh, type DshSuperagentKey } from './locales.ts'
import { PanelProvider, usePanel, usePanelData } from './provider.tsx'
import { HOME, initialLocation, remember, routeLabel, type Route } from './route.ts'
import type { T } from './text.ts'
import { TicketPage } from './ticket.tsx'

export interface AppProps {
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

function Pages({ route }: { route: Route }) {
  const { t } = usePanel()
  const { state, error, reload } = usePanelData()
  const [glossary, setGlossary] = useState(false)

  if (route.page === 'ticket') {
    return <div className="dt-page">
      <div className="dt-column">
        {error && <p className="dt-error" role="status">{error.message}</p>}
        <main id="dt-page" className="dt-main"><TicketPage key={route.id} id={route.id} /></main>
      </div>
      <Glossary open={glossary} onClose={() => setGlossary(false)} />
    </div>
  }

  return <div className="dt-shell">
    {!state ? (
      <div className="dt-board-state">
        {error ? <>
          <Icon name="alert" size={20} />
          <p className="dt-error" role="alert">{error.message}</p>
          <Button variant="outline" size="sm" icon={<Icon name="refresh" size={14} />} onClick={() => { void reload() }}>{t('retryLoad')}</Button>
        </> : <p className="dt-hint">{t('loading')}</p>}
      </div>
    ) : <>
      {error && <div className="dt-error-strip" role="status"><Icon name="alert" size={14} /><span>{error.message}</span></div>}
      <TaskWorkbench state={state} onOpenGlossary={() => setGlossary(true)} />
    </>}
    <Glossary open={glossary} onClose={() => setGlossary(false)} />
  </div>
}

/** Root read-only task panel component managing route history and shared panel state. */
export function App({ t, openSession }: AppProps) {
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
    <Pages route={location.route} />
  </PanelProvider>
}
