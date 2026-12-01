/** Execution workbench board (4-column stage Kanban) and Linear-style split-pane Ticket peek inspector. */
import { useEffect, type MutableRefObject } from 'react'
import { usePoll, type TicketRow } from './api.ts'
import { Button, Icon, StateDot, type DotState } from './controls.tsx'
import { ticketMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { ThreadChip } from './rows.tsx'
import { readableMarkers, valueLabel } from './text.ts'
import { ActionLink, ConfirmButton, Hint, LabelValue, LoadState, MarkdownLite, SessionButton, StageMark, When } from './widgets.tsx'

type ColumnKey = 'person' | 'working' | 'idle' | 'ended'
const COLUMNS: readonly { key: ColumnKey; dot: DotState; label: 'ticketFilter.person' | 'ticketFilter.working' | 'ticketFilter.idle' | 'ticketFilter.ended' }[] = [
  { key: 'person', dot: 'warning', label: 'ticketFilter.person' },
  { key: 'working', dot: 'ongoing', label: 'ticketFilter.working' },
  { key: 'idle', dot: 'done', label: 'ticketFilter.idle' },
  { key: 'ended', dot: 'idle', label: 'ticketFilter.ended' },
]

function BoardCard({ ticket, peeked, onPeek }: {
  ticket: TicketRow; peeked: boolean; onPeek: (ticket: TicketRow, opener: HTMLButtonElement) => void
}) {
  const { t, navigate } = usePanel()
  const status = ticketMark(t, ticket)
  const snippet = ticket.note?.text ?? ticket.summary.split('\n')[0] ?? ''
  return <article className="dt-board-card" data-state={status.dot} data-peeked={peeked || undefined}>
    <div className="dt-board-card-top">
      <StageMark state={status.dot} icon={status.icon} label={status.label} />
      <span className="dt-board-id">#{ticket.id.slice(0, 6)}</span>
      <button type="button" className="dt-peek-btn" aria-label={t('peekTicket', { title: ticket.title })}
        aria-expanded={peeked} title={t('peekTicket', { title: ticket.title })}
        onClick={event => onPeek(ticket, event.currentTarget)}><Icon name="panel" size={14} /></button>
    </div>
    <button type="button" className="dt-board-card-title"
      onClick={() => navigate({ page: 'execution', id: ticket.id })}>{ticket.title}</button>
    {snippet && <p className={ticket.note?.error ? 'dt-board-snippet dt-ticket-note-error' : 'dt-board-snippet'}>
      {readableMarkers(t, snippet)}
    </p>}
    <div className="dt-board-card-foot">
      {ticket.threads[0] && <ThreadChip thread={ticket.threads[0]} />}
      <When at={ticket.updatedAt} />
    </div>
  </article>
}

export function ExecutionBoard({ peekId, onPeek, onItems, reloadRef }: {
  peekId: string | undefined; onPeek: (ticket: TicketRow, opener: HTMLButtonElement) => void
  onItems: (items: TicketRow[]) => void; reloadRef: MutableRefObject<(() => Promise<void>) | undefined>
}) {
  const { t, call } = usePanel()
  const { data, error, reload } = usePoll(() => Promise.all([
    call('GET tickets', { query: { state: 'open', limit: 50 } }),
    call('GET tickets', { query: { state: 'ended', limit: 20 } }),
  ]), [])
  useEffect(() => {
    reloadRef.current = reload
    return () => { reloadRef.current = undefined }
  }, [reload, reloadRef])
  useEffect(() => {
    if (data) onItems([...data[0].items, ...data[1].items])
  }, [data, onItems])
  if (!data) return <LoadState error={error} loading />
  const [open, ended] = data
  const grouped: Record<ColumnKey, TicketRow[]> = {
    person: open.items.filter(item => item.stage === 'person'),
    working: open.items.filter(item => item.stage === 'working'),
    idle: open.items.filter(item => item.stage === 'idle'),
    ended: ended.items,
  }
  return <>
    {error && <LoadState error={error} loading={false} />}
    <div className="dt-board">
      {COLUMNS.map(column => {
        const items = grouped[column.key]
        return <section key={column.key} className="dt-board-col" data-col={column.key}>
          <header className="dt-board-head">
            <StateDot state={column.dot} />
            <h3 className="dt-board-title">{t(column.label)}</h3>
            <span className="dt-board-count">{items.length}</span>
          </header>
          <div className="dt-board-list">
            {items.length ? items.map(ticket => <BoardCard key={ticket.id} ticket={ticket} peeked={peekId === ticket.id}
              onPeek={onPeek} />) : <div className="dt-board-empty">{t('boardEmpty')}</div>}
          </div>
        </section>
      })}
    </div>
  </>
}

export function TicketPeek({ ticket, onClose, onChanged }: {
  ticket: TicketRow; onClose: () => void; onChanged: () => Promise<void>
}) {
  const { t, call, navigate } = usePanel()
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose])
  const status = ticketMark(t, ticket)
  const answer = ticket.reply && ticket.stage === 'person' && ticket.action === 'answer' ? ticket.reply : undefined
  const after = async (request: Promise<unknown>) => { await request; await onChanged() }
  return <aside className="dt-peek" aria-label={ticket.title}>
    <div className="dt-peek-head">
      <StageMark state={status.dot} icon={status.icon} label={status.label} />
      <span className="dt-board-id">#{ticket.id.slice(0, 8)}</span>
      <button type="button" className="dt-modal-close" aria-label={t('close')} onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
    </div>
    <h3 className="dt-peek-title">{ticket.title}</h3>
    <div className="dt-row-meta">
      <LabelValue label={t('ticketMandateLabel')} value={valueLabel(t, 'strength', ticket.strength)} />
      <LabelValue label={t('ticketUpdatedLabel')} value={<When at={ticket.updatedAt} />} />
      {ticket.undelivered > 0 && <LabelValue label={t('ticketUndeliveredLabel')} value={ticket.undelivered} />}
    </div>
    {ticket.attention && <div className="dt-banner">
      <span className="dt-banner-label">{t('attentionPrefix')}</span>
      <MarkdownLite text={ticket.attention.question} />
    </div>}
    <div className="dt-peek-section">
      <div className="dt-peek-label">{t('peekSummary')}</div>
      {ticket.summary ? <MarkdownLite text={ticket.summary} /> : <Hint>{t('peekNoSummary')}</Hint>}
    </div>
    {ticket.threads.length > 0 && <div className="dt-peek-chips">
      {ticket.threads.map(thread => <ThreadChip key={thread.key} thread={thread} />)}
    </div>}
    <div className="dt-peek-actions">
      <Button variant="primary" size="sm" onClick={() => navigate({ page: 'execution', id: ticket.id })}>{t('openFullTicket')}</Button>
      {ticket.sessionId && <SessionButton variant="outline" sessionId={ticket.sessionId} />}
      {answer && <ActionLink href={answer.url} icon="message">{t('answerIn', { source: valueLabel(t, 'source', answer.source) })}</ActionLink>}
      {ticket.actions.retry && <ConfirmButton variant="outline" icon="refresh" label={t('retry')} title={t('retryTitle')}
        message={t('retryConfirm', { title: ticket.title })}
        onConfirm={() => after(call('POST tickets/:id/retry', { id: ticket.id }))} />}
      {ticket.actions.stop && <ConfirmButton variant="outline" icon="stop" label={t('stop')} title={t('stopConfirmTitle')}
        message={t('stopConfirm', { title: ticket.title })}
        onConfirm={() => after(call('POST tickets/:id/stop', { id: ticket.id }))} />}
    </div>
  </aside>
}
