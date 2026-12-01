import { contribution } from '../remote/client.js'
import { en, zh } from './locales.js'
import { styles } from './styles.js'
import { createDetail } from './detail.js'
import { detailStyles } from './detail-styles.js'
import { canvasStyles } from './canvas-styles.js'
import { createCanvas } from './canvas.js'
import { createExecution, executionChoices, isActivity, ticketChoiceKey } from './execution.js'
import { executionStyles } from './execution-styles.js'
import { createSnapshotHook } from './snapshots.js'
import { createBoard } from './board.js'
import { boardStyles } from './board-styles.js'
import { filterTickets, returnTargets, statuses, ticketNavigation } from './model.js'
import { createNativeChat, createNativeNavigation } from './native-chat.js'

const PANEL = 'dsh-superagent'
const NS = 'localDshSuperAgent'
const EMPTY_ROWS = []
export const PRIMARY_VIEWS = [['board', 'boardHeading', 'board'], ['list', 'listHeading', 'list'], ['execution', 'executionTab', 'flowGraph']]

export function primaryDestination(pane, key, rtl = false) {
  const at = PRIMARY_VIEWS.findIndex(([view]) => view === pane)
  const count = PRIMARY_VIEWS.length
  if (at < 0) return undefined
  if (key === 'Home') return PRIMARY_VIEWS[0][0]
  if (key === 'End') return PRIMARY_VIEWS[count - 1][0]
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return undefined
  const delta = (key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1)
  return PRIMARY_VIEWS[(at + delta + count) % count][0]
}
const icons = {
  desk: 'M3.5 6h13A1.5 1.5 0 0 1 18 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 16.5v-9A1.5 1.5 0 0 1 3.5 6ZM7 6V4.5A1.5 1.5 0 0 1 8.5 3h3A1.5 1.5 0 0 1 13 4.5V6M2 10.5c3 2 13 2 16 0M9 12h2',
  back: 'M15 10H5m4-4-4 4 4 4',
  peek: 'M3 4h14v12H3zM11 4v12m2.5-8H15m-1.5 3H15', close: 'm5 5 10 10m0-10L5 15',
  refresh: 'M15.75 9a6 6 0 1 0-1.5 5.25M16 5v4h-4',
  board: 'M3 4h14v12H3zM8 4v12m4-12v12', list: 'M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01',
  attention: 'M10 5.8v4.6m0 3.4h.01M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  active: 'm8.5 6.8 4.7 3.2-4.7 3.2V6.8ZM17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  ended: 'm6.8 10 2.15 2.2 4.6-4.6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  other: 'M6 10h.01m4 0h.01m4 0h.01M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  search: 'M13.5 13.5 17 17m-2-7.6a5.6 5.6 0 1 1-11.2 0 5.6 5.6 0 0 1 11.2 0Z',
  flowBubble: 'M3 5a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8l-4 3v-3a1 1 0 0 1-1-1V5Zm4 4h6',
  flowReviewMark: 'M12 3H5v14h10v-4M12 3l3 3h-3V3ZM8 11l2 2 6-6',
  flowGraph: 'M7 6h6m-7 1v6m8-6v6m-7 1h6M4 4h3v3H4zm9 0h3v3h-3zM4 13h3v3H4zm9 0h3v3h-3z',
}

export function createClient(require) {
  const { createElement: h, useEffect, useId, useLayoutEffect, useRef, useState } = require('react')

  function Icon({ name, size = 16 }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: icons[name] }))
  }

  function Button({ tone = '', icon, children, buttonRef, ...props }) {
    return h('button', { type: 'button', ref: buttonRef, ...props, className: `sa-button ${tone ? `sa-${tone}` : ''}` }, icon && h(Icon, { name: icon }), children)
  }

  function Notice({ t, failure, children }) {
    if (!failure && !children) return null
    return h('div', { className: `sa-info${failure ? ' sa-error' : ''}`, role: failure ? 'alert' : 'status' },
      failure && h('p', null, t(failure.key)),
      failure?.code && h('bdi', { className: 'sa-error-code' }, failure.code), children)
  }

  const stampFormats = new Map()
  function stamp(value, precision) {
    const date = new Date(value)
    if (!value || !Number.isFinite(date.getTime())) return null
    let formatted
    try {
      const lang = globalThis.document?.documentElement.lang || undefined
      const timeStyle = precision === 'precise' ? 'medium' : 'short'
      const key = `${lang}:${timeStyle}`
      if (!stampFormats.has(key)) stampFormats.set(key, new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle }))
      formatted = stampFormats.get(key).format(date)
    } catch { formatted = date.toLocaleString() }
    return h('time', { dateTime: date.toISOString() }, formatted)
  }

  function Status({ ticket, t }) {
    const known = statuses.includes(ticket.status)
    const uncertain = ticket.status === 'stopping' && ticket.executionUncertain === true
    return h('span', { className: `sa-status${known ? ` sa-status-${ticket.status}` : ''}${uncertain ? ' sa-status-uncertain' : ''}` },
      h('span', { className: 'sa-dot', 'aria-hidden': true }), t(uncertain ? 'stoppingUnknown' : known ? ticket.status : 'unknownStatus'))
  }

  function shortStamp(value, t) {
    const date = new Date(value)
    if (!value || !Number.isFinite(date.getTime())) return null
    const lang = globalThis.document?.documentElement.lang || undefined
    const elapsed = Date.now() - date.getTime()
    let label
    const minute = 60000, hour = 60 * minute, day = 24 * hour
    try {
      if (elapsed >= 0 && elapsed < minute) label = t('recentlyUpdated')
      else if (elapsed >= minute && elapsed < 7 * day) {
        const unit = elapsed >= day ? 'day' : elapsed >= hour ? 'hour' : 'minute'
        const duration = unit === 'day' ? day : unit === 'hour' ? hour : minute
        label = new Intl.RelativeTimeFormat(lang, { numeric: 'always' }).format(-Math.floor(elapsed / duration), unit)
      } else label = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(date)
    } catch { label = date.toLocaleDateString() }
    return h('time', { dateTime: date.toISOString(), title: stamp(value)?.props.children }, label)
  }

  function Row({ t, ticket, onOpen, onPreview, rememberRef, rememberPreview, previewed, controls }) {
    const time = shortStamp(ticket.updatedAt, t)
    return h('li', { className: 'sa-row-item', 'data-previewed': previewed || undefined }, h('button', { type: 'button', className: 'sa-row sa-table-row', ref: rememberRef, onClick: onOpen },
      h('span', { className: 'sa-row-main' }, h('bdi', { className: 'sa-ticket-ref', title: ticket.id }, ticket.id.slice(0, 11)),
        h('span', { className: 'sa-row-title', dir: 'auto' }, ticket.title)),
      h('span', { className: 'sa-row-workspace sa-meta' }, h('bdi', null, ticket.workspaceLabel ?? '—')),
      h('span', { className: 'sa-row-state' }, h(Status, { ticket, t })),
      h('span', { className: 'sa-row-time sa-meta' }, time)),
      
      h('button', { type: 'button', className: 'sa-button sa-quiet sa-peek-toggle', ref: rememberPreview, onClick: onPreview,
        'aria-label': t('previewTicket', { title: ticket.title }), 'aria-expanded': !!previewed, 'aria-controls': previewed ? controls : undefined },
      h(Icon, { name: 'peek', size: 17 })))
  }

  const Canvas = createCanvas({ h, Icon, stamp, useState, useId })
  const Detail = createDetail({ createElement: h, useId, useRef, useLayoutEffect }, { Button, Status, stamp, Canvas })

  const Execution = createExecution({ h, useId, useState, Button, Icon, stamp })
  const Board = createBoard({ h, Icon, Status, shortStamp, useId })
  const useSnapshot = createSnapshotHook({ useEffect, useRef, useState })
  const NativeChat = createNativeChat({ h, useId, useLayoutEffect, useRef, useState, Button, Notice })

  function Workbench({ t, getRemote, mountError, navigation, viewState }) {
    const [pane, setPane] = useState(viewState.pane ?? 'board')
    const [group, setGroup] = useState(viewState.group ?? 'tickets')
    const [boardWorkspace, setBoardWorkspace] = useState(viewState.boardWorkspace ?? '')
    const [selected, setSelected] = useState(viewState.selected ?? null)
    const [previewId, setPreviewId] = useState(viewState.previewId ?? null)
    const [detailView, setDetailView] = useState(viewState.detailView ?? 'content')
    const [backPane, setBackPane] = useState(viewState.backPane ?? 'board')
    const [traceKey, setTraceKey] = useState(viewState.traceKey ?? null)
    const [paused, setPaused] = useState(viewState.paused ?? false)
    const [filters, setFilters] = useState(viewState.filters ?? { search: '', status: '', workspace: '' })
    const board = useSnapshot({ method: 'list', getRemote, validate: Array.isArray, unavailable: 'listUnavailable', enabled: !mountError })
    const activity = useSnapshot({ method: 'activity', getRemote, validate: isActivity, unavailable: 'activityUnavailable', optional: true,
      enabled: !mountError && pane === 'execution' })
    const rows = useRef(new Map())
    const peekButtons = useRef(new Map())
    const peekHeading = useRef(null)
    const groups = useRef(new Map())
    const primary = useRef(new Map())
    const listHeading = useRef(null)
    const boardHeading = useRef(null)
    const executionHeading = useRef(null)
    const ticketLink = useRef(null)
    const searchField = useRef(null)
    const title = useRef(null)
    const root = useRef(null)
    const pendingFocus = useRef(null)
    const returnFocus = useRef(viewState.returnFocus ?? null)
    const listScroll = useRef(viewState.listScroll ?? 0)
    const restoreScroll = useRef(viewState.scrollTop ?? 0)
    const id = useId()
    const tickets = board.value ?? EMPTY_ROWS
    // DSH replaces the main-slot entry on native navigation. Retain view choices, not stale data.
    useLayoutEffect(() => {
      Object.assign(viewState, { pane, group, boardWorkspace, selected, previewId, detailView, backPane, traceKey, paused, filters,
        returnFocus: returnFocus.current, listScroll: listScroll.current })
    }, [viewState, pane, group, boardWorkspace, selected, previewId, detailView, backPane, traceKey, paused, filters])
    useLayoutEffect(() => {
      if (restoreScroll.current === null || !(pane === 'execution' ? activity.ready : board.ready)) return
      if (root.current) root.current.scrollTop = restoreScroll.current
      restoreScroll.current = null
    }, [pane, board.ready, activity.ready])
    const ticket = tickets.find(row => row.id === selected)
    const current = pane === 'execution' ? activity : board
    const failure = mountError ? { key: 'remoteUnavailable' } : current.failure
    const choices = pane === 'execution' ? executionChoices(activity.value?.streams ?? EMPTY_ROWS, tickets, activity.verified) : EMPTY_ROWS
    const choice = traceKey == null ? choices[0] : choices.find(item => item.key === traceKey)
    const defaultTraceKey = activity.verified ? choices[0]?.key : null
    // An arriving event can reorder options but should not change the user's context.
    useEffect(() => {
      if (defaultTraceKey && traceKey == null) setTraceKey(defaultTraceKey)
    }, [defaultTraceKey, traceKey])

    useLayoutEffect(() => {
      const target = pendingFocus.current
      if (!target) return
      pendingFocus.current = null
      if (target === 'detail') (title.current ?? primary.current.get(pane))?.focus()
      if (target === 'peek') (peekHeading.current ?? listHeading.current)?.focus({ preventScroll: false })
      if (target === 'peek-back') (peekButtons.current.get(returnFocus.current?.peek) ?? listHeading.current)?.focus({ preventScroll: true })
      if (target === 'primary') primary.current.get(pane)?.focus({ preventScroll: true })
      if (target === 'execution') executionHeading.current?.focus({ preventScroll: true })
      if (target === 'execution-link') (ticketLink.current?.firstElementChild ?? executionHeading.current)?.focus({ preventScroll: true })
      if (target === 'list') {
        const scroll = root.current
        if (scroll) scroll.scrollTop = listScroll.current
        const from = returnFocus.current
        const button = from?.ids?.map(key => rows.current.get(key)).find(Boolean)
        const bucket = pane === 'list' && from?.group ? groups.current.get(from.group) : undefined
        const destination = button ?? bucket ?? searchField.current ?? listHeading.current ?? boardHeading.current ?? primary.current.get(pane)
        destination?.focus({ preventScroll: true })
        if (scroll && destination && destination !== listHeading.current) {
          const { top, bottom } = destination.getBoundingClientRect()
          const viewport = scroll.getBoundingClientRect()
          if (top < viewport.top || bottom > viewport.bottom) destination.scrollIntoView({ block: 'nearest' })
        }
      }
    }, [selected, previewId, pane, group, board.ready, choice?.key])

    function togglePreview(ticketId) {
      if (previewId === ticketId) return closePreview()
      returnFocus.current = { peek: ticketId }
      pendingFocus.current = 'peek'
      setPreviewId(ticketId)
    }
    function closePreview() {
      pendingFocus.current = 'peek-back'
      setPreviewId(null)
    }

    function scrollTop() { if (root.current) root.current.scrollTop = 0 }
    function openTicket(item, shown) {
      setPreviewId(null)
      listScroll.current = root.current?.scrollTop ?? 0
      returnFocus.current = { group, ids: returnTargets(shown.map(row => row.id), item.id) }
      pendingFocus.current = 'detail'
      setBackPane(pane)
      setSelected(item.id)
      setDetailView(['queued', 'running', 'stopping', 'blocked'].includes(item.status) ? 'canvas' : 'content')
      scrollTop()
    }
    function openFromExecution(ticketId) {
      // Pin an automatically selected stream so new activity cannot change the return destination.
      setTraceKey(choice?.key ?? ticketChoiceKey(ticketId))
      pendingFocus.current = 'detail'
      setBackPane('execution')
      setPane('list')
      setSelected(ticketId)
      setDetailView('content')
      scrollTop()
    }
    function showExecution(ticketId) {
      setTraceKey(ticketChoiceKey(ticketId))
      pendingFocus.current = 'execution'
      setSelected(null)
      setPane('execution')
      scrollTop()
    }
    function leave() {
      pendingFocus.current = backPane === 'execution' ? 'execution-link' : 'list'
      setSelected(null)
      setPane(backPane)
      if (backPane === 'execution') scrollTop()
    }
    function changePane(next) {
      if (next === pane && !selected) return
      pendingFocus.current = 'primary'
      setPreviewId(null)
      setSelected(null)
      setPane(next)
      scrollTop()
    }
    function movePrimary(event) {
      const next = primaryDestination(pane, event.key, globalThis.document?.documentElement.dir === 'rtl')
      if (!next) return
      event.preventDefault()
      changePane(next)
    }
    function changeGroup(next) {
      if (next === group) return
      setGroup(next)
      setPreviewId(null)
      setFilters(value => ({ ...value, status: '' }))
    }

    const shortLabel = key => key === 'active' ? 'activeTab' : key === 'ended' ? 'endedTab' : key
    const backLabel = backPane === 'execution' ? t('backToExecution')
      : backPane === 'board' ? t('backToBoard') : t('backToList')
    const lastSync = current.last ? t('lastSync', { time: stamp(current.last)?.props.children ?? '' }) : null
    const stale = pane === 'execution' ? 'activityStale' : 'stale'
    const remember = (ref, key) => node => { if (node) ref.current.set(key, node); else ref.current.delete(key) }
    const scopeMessage = current.ready && !current.verified
      ? h('div', { className: 'sa-info', role: 'status' }, h('p', null, t(stale)), lastSync && h('p', { className: 'sa-meta' }, lastSync)) : null

    const workspaceChoices = [...new Map(tickets.filter(row => row.workspaceId)
      .map(row => [row.workspaceId, { id: row.workspaceId, label: row.workspaceLabel || row.workspaceId }])).values()]

    function renderTicketViews() {
      if (!board.ready) return !failure && h('p', { className: 'sa-meta', role: 'status' }, t('loading'))
      if (selected) return ticket ? h(Detail, { t, ticket, backLabel, back: leave, detailView, setDetailView, fresh: board.verified,
        replyChat: !mountError && board.verified && ticket.status === 'waiting' && ticket.question
          ? h(NativeChat, { key: `${ticket.id}:${ticket.question.id}:${ticket.question.revision}`,
            t, getRemote, navigation, ticketId: ticket.id, question: ticket.question }) : null,
        focusHeading: title, showExecution: backPane !== 'execution' ? () => showExecution(ticket.id) : undefined })
        : h('section', { className: 'sa-detail' }, h(Button, { tone: 'quiet', icon: 'back', onClick: leave }, backLabel),
          h('h2', { ref: title, tabIndex: -1 }, t('missingTicket')))
      if (pane === 'list') return renderList()
      const visible = filterTickets(tickets, { workspace: boardWorkspace })
      return h('section', { className: 'sa-visual-board', 'aria-labelledby': `${id}-board` },
        h('header', { className: 'sa-view-heading sa-visual-board-head' },
          h('div', null, h('h2', { id: `${id}-board`, ref: boardHeading, tabIndex: -1 }, t('boardHeading')),
            h('p', { className: 'sa-meta' }, t('lanesIntro'))),
          h('div', { className: 'sa-view-tools' },
            h('span', { className: 'sa-result-count' }, t('visibleTickets', { count: visible.length })),
            (workspaceChoices.length > 0 || !!boardWorkspace) && h('select', { className: 'sa-board-workspace', 'aria-label': t('workspace'),
              value: boardWorkspace, onChange: event => setBoardWorkspace(event.target.value) },
            h('option', { value: '' }, t('allWorkspaces')),
            boardWorkspace && !workspaceChoices.some(option => option.id === boardWorkspace) && h('option', { value: boardWorkspace }, t('unavailableWorkspaceOption')),
            workspaceChoices.map(option => h('option', { key: option.id, value: option.id }, option.label))))),
        h(Board, { t, tickets: visible, onOpen: item => openTicket(item, visible), rememberCard: key => remember(rows, key) }))
    }

    function renderList() {
      const filtered = filterTickets(tickets, { ...filters, group: group === 'tickets' ? '' : group })
      const peek = filtered.find(item => item.id === previewId)
      const updateFilters = value => { setFilters(value); setPreviewId(null) }
      const activeFilter = !!(filters.search || filters.status || filters.workspace)
      const preview = peek && h('aside', { className: 'sa-peek', id: `${id}-peek`, 'aria-labelledby': `${id}-peek-heading`,
        onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault(); closePreview() } } },
        h('div', { className: 'sa-peek-head' }, h('div', null, h('p', { className: 'sa-kicker' }, t('quickPreview')),
          h('h3', { id: `${id}-peek-heading`, ref: peekHeading, tabIndex: -1, dir: 'auto' }, peek.title)),
        h('button', { type: 'button', className: 'sa-button sa-quiet', onClick: closePreview, title: t('closePreview'), 'aria-label': t('closePreview') }, h(Icon, { name: 'close' }))),
        h('p', { className: 'sa-peek-meta' }, h(Status, { t, ticket: peek }), h('bdi', { className: 'sa-meta' }, peek.workspaceLabel ?? '—'),
          h('bdi', { className: 'sa-ticket-ref', title: peek.id }, peek.id.slice(0, 11))),
        h('section', { className: 'sa-peek-body' }, h('h4', null, t(peek.question ? 'question' : peek.candidate ? 'report' : 'objective')),
          h('p', { className: 'sa-text', dir: 'auto' }, peek.question?.text ?? peek.candidate?.report ?? peek.objective)),
        h('div', { className: 'sa-peek-actions' },
          h(Button, { icon: 'desk', onClick: () => openTicket(peek, filtered) }, t('openFullTicket')),
          h(Button, { tone: 'quiet', icon: 'flowGraph', onClick: () => { setPreviewId(null); showExecution(peek.id) } }, t('executionTab'))))
      return h('section', { className: 'sa-list-pane', 'aria-labelledby': `${id}-list` },
        h('header', { className: 'sa-view-heading sa-list-heading' },
          h('div', null, h('h2', { id: `${id}-list`, tabIndex: -1, ref: listHeading }, t('listHeading')),
            h('p', { className: 'sa-meta' }, t(group === 'tickets' ? 'tableIntro' : `${group}Intro`))),
          h('span', { className: 'sa-result-count' }, t('visibleTickets', { count: filtered.length }))),
        h('div', { className: 'sa-nav sa-board-nav', role: 'group', 'aria-label': t('boardGroups') }, ticketNavigation(tickets, group).map(({ key, count }) =>
          h('button', { type: 'button', key, className: 'sa-tab', 'data-view': key, ref: remember(groups, key),
            'aria-pressed': group === key, onClick: () => changeGroup(key) },
          key !== 'tickets' && h(Icon, { name: key }), h('span', null, t(shortLabel(key))), h('span', { className: 'sa-tab-count' }, count)))),
        !tickets.length ? h('div', { className: 'sa-empty' }, h('span', { className: 'sa-emblem' }, h(Icon, { name: 'desk', size: 22 })),
          h('h3', null, t('noTickets')), h('p', { className: 'sa-meta' }, t('noTicketsBody'))) : h('div', { className: 'sa-list-content' },
          h('div', { className: 'sa-filters' },
            h('div', { className: 'sa-search' }, h(Icon, { name: 'search' }),
              h('input', { ref: searchField, type: 'search', 'aria-label': t('search'), placeholder: t('searchPlaceholder'),
                value: filters.search, onChange: event => updateFilters({ ...filters, search: event.target.value }) })),
            h('select', { 'aria-label': t('status'), value: filters.status, onChange: event => updateFilters({ ...filters, status: event.target.value }) },
              h('option', { value: '' }, t('allStatuses')), statuses.map(status => h('option', { key: status, value: status }, t(status)))),
            h('select', { 'aria-label': t('workspace'), value: filters.workspace, onChange: event => updateFilters({ ...filters, workspace: event.target.value }) },
              h('option', { value: '' }, t('allWorkspaces')), workspaceChoices.map(row => h('option', { key: row.id, value: row.id }, row.label))),
            activeFilter && h(Button, { tone: 'quiet', onClick: () => updateFilters({ search: '', status: '', workspace: '' }) }, t('clearFilters'))),
          h('div', { className: 'sa-board-body', 'data-peek': !!peek || undefined },
             filtered.length ? h('div', { className: 'sa-table' }, h('div', { className: 'sa-table-head', 'aria-hidden': true },
            h('span', null, t('title')), h('span', null, t('workspace')), h('span', null, t('status')), h('span', null, t('updated'))),
            h('ul', { className: 'sa-rows' }, filtered.map(item => h(Row, { key: item.id, t, ticket: item,
              onOpen: event => event.shiftKey ? togglePreview(item.id) : openTicket(item, filtered), rememberRef: remember(rows, item.id),
               onPreview: () => togglePreview(item.id), rememberPreview: remember(peekButtons, item.id), previewed: item.id === previewId,
               controls: `${id}-peek` }))))
            : h('div', { className: 'sa-empty' }, h('p', null, t(activeFilter || group === 'tickets' ? 'noResults' : group === 'attention' ? 'attentionEmpty' : 'boardEmpty'))), preview)))
    }

    return h('article', { className: 'sa-workbench', ref: root, 'aria-labelledby': `${id}-heading`,
      onScroll: event => { if (restoreScroll.current === null) viewState.scrollTop = event.currentTarget.scrollTop } },
      h('style', null, styles + detailStyles + canvasStyles + executionStyles + boardStyles), h('div', { className: 'sa-shell' },
        h('header', { className: 'sa-page-head' }, h('div', { className: 'sa-branding' },
          h('span', { className: 'sa-emblem' }, h(Icon, { name: 'desk', size: 20 })),
          h('div', null, h('h1', { id: `${id}-heading` }, t('panel')), h('p', { className: 'sa-meta' }, t('workbenchSubtitle')))),
          h(NativeChat, { t, getRemote, navigation, unavailable: mountError })),
        h('div', { className: 'sa-toolbar' },
          h('div', { className: 'sa-primary-nav', role: 'tablist', 'aria-label': t('nav'), onKeyDown: movePrimary }, PRIMARY_VIEWS.map(([key, label, icon]) =>
            h('button', { type: 'button', key, className: 'sa-tab', 'data-view': key, ref: remember(primary, key),
              id: `${id}-tab-${key}`, role: 'tab', 'aria-selected': pane === key, tabIndex: pane === key ? 0 : -1,
               'aria-controls': `${id}-pane-${key}`, onClick: () => changePane(key) }, h(Icon, { name: icon }), t(label)))),
          !mountError && h('div', { className: 'sa-sync-actions' },
             current.verified && h('span', { className: 'sa-sync', title: lastSync ?? undefined }, h('i', { 'aria-hidden': true }), t('snapshotSynced')),
             h(Button, { tone: 'quiet', icon: 'refresh', 'aria-busy': current.loading || undefined,
            'aria-disabled': current.loading || undefined, title: lastSync ?? undefined, onClick: () => { if (!current.loading) void current.refresh() } },
          t(current.loading ? 'refreshing' : 'refresh')))),
         h('div', { className: 'sa-main' },
        failure ? h(Notice, { t, failure }, current.ready && h('p', null, t(stale)), lastSync && h('p', { className: 'sa-meta' }, lastSync)) : scopeMessage,
        PRIMARY_VIEWS.map(([key]) => h('div', { key, id: `${id}-pane-${key}`, role: 'tabpanel', 'aria-labelledby': `${id}-tab-${key}`, hidden: pane !== key,
           tabIndex: pane === key ? 0 : undefined }, pane !== key ? null : pane !== 'execution' ? renderTicketViews() : h(Execution, {
             t, activity: mountError ? { ...activity, failure } : activity, choices, choice,
          expectedChoice: traceKey, onChoose: setTraceKey, onTicket: openFromExecution, headingRef: executionHeading, ticketLink, paused, setPaused }))))))
  }

  return {
    inject: ['slots', 'locale', 'remote'],
    async apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'SuperAgent: locale')
      const t = ctx.locale.bind(NS)
      let mountError = false
      try {
        const dispose = await ctx.remote.$mount(contribution)
        ctx.effect(() => dispose, 'SuperAgent: Remote lifecycle')
      } catch { mountError = true }
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 23, locale: NS, label: () => t('panel') },
        ({ size }) => h(Icon, { size, name: 'desk' })))
      const viewState = {}
      const registerMain = (owner, unavailable) => {
        const getRemote = () => owner.remote.superAgent
        const navigation = createNativeNavigation(name => owner.get(name))
        owner.slots.inject('main', () => owner.slots.register({
          name: 'main', key: PANEL, locale: NS, inject: () => ({}),
        }, ({ t: translate }) => h(Workbench, { t: translate ?? t, getRemote, navigation, viewState, mountError: unavailable })))
      }
      if (mountError) registerMain(ctx, true)
      else ctx.inject(['remote.superAgent', 'remote', 'slots'], owner => { registerMain(owner, false) })
    },
  }
}
