import { createFlowGraphic } from './canvas.js'

const roleNames = { router: ['roleRouter', 'flowGraph'], worker: ['flowWorker', 'active'] }
const roleStates = { running: 'roleRunning', idle: 'roleIdle', unknown: 'roleUnknown' }
const eventNames = {
  'turn-started': 'eventTurnStarted', 'turn-completed': 'eventTurnCompleted', 'turn-interrupted': 'eventTurnInterrupted',
  'dispatch-requested': 'eventDispatchRequested', 'dispatch-confirmed': 'eventDispatchConfirmed',
  'reply-requested': 'eventReplyRequested', 'reply-confirmed': 'eventReplyConfirmed', 'request-rejected': 'eventRequestRejected',
  'question-notified': 'eventQuestionNotified', 'report-notified': 'eventReportNotified',
  'question-produced': 'eventQuestionProduced', 'report-produced': 'eventReportProduced',
}
const choiceStates = {
  traceGroupRunning: 'traceStateRunning', traceGroupRecorded: 'traceStateRecorded', traceGroupUnavailable: 'traceStateUnavailable',
}
const choiceGroups = Object.keys(choiceStates)
const dateValue = value => typeof value === 'string' ? Date.parse(value) : NaN
const dateRank = value => {
  const rank = dateValue(value)
  return Number.isFinite(rank) ? rank : -Infinity
}
const dateOrder = (a, b) => dateRank(b) - dateRank(a)
const isRecordedEvent = (event, linked) => typeof event?.id === 'string' && !!event.id && Object.hasOwn(roleNames, event.role)
  && (linked || event.role === 'router') && Number.isFinite(dateValue(event.at))
export const ticketChoiceKey = id => `ticket:${id}`
export const isActivity = value => Array.isArray(value?.streams) && typeof value.limited === 'boolean'

export function executionChoices(streams, tickets, fresh = false) {
  const choices = new Map()
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]))
  for (const stream of streams) {
    if (typeof stream?.id !== 'string' || !stream.id) continue
    const ticketId = typeof stream.ticketId === 'string' && stream.ticketId ? stream.ticketId : null
    const key = ticketId ? ticketChoiceKey(ticketId) : `stream:${stream.id}`
    const ticket = ticketId ? byId.get(ticketId) : null
    const title = ticket?.title || (typeof stream.title === 'string' ? stream.title : null)
    const states = [stream.roles?.router, ...(ticketId ? [stream.roles?.worker] : [])]
    const observed = (Array.isArray(stream.events) && stream.events.some(event => isRecordedEvent(event, !!ticketId)))
      || states.some(state => state === 'running' || state === 'idle')
    const current = fresh && states.includes('running')
    const group = current ? 'traceGroupRunning' : observed ? 'traceGroupRecorded' : 'traceGroupUnavailable'
    if (!choices.has(key)) choices.set(key, { key, ticket, ticketId, stream: observed ? stream : null, title, at: stream.updatedAt, group })
  }
  for (const ticket of tickets) {
    const key = ticketChoiceKey(ticket.id)
    if (!choices.has(key)) choices.set(key, { key, ticket, ticketId: ticket.id, stream: null, title: ticket.title, at: ticket.updatedAt, group: 'traceGroupUnavailable' })
  }
  return [...choices.values()].sort((a, b) => choiceGroups.indexOf(a.group) - choiceGroups.indexOf(b.group) || dateOrder(a.at, b.at))
}

export function projectActivity(stream, fresh) {
  const linked = typeof stream.ticketId === 'string' && !!stream.ticketId
  const events = (Array.isArray(stream.events) ? stream.events : [])
    .filter(event => isRecordedEvent(event, linked))
    .map(event => ({ id: event.id, at: event.at, role: event.role, label: Object.hasOwn(eventNames, event.kind) ? eventNames[event.kind] : 'eventUnknown' }))
    .sort((a, b) => dateOrder(a.at, b.at))
  const nodes = Object.entries(roleNames).filter(([role]) => role === 'router' || linked).map(([key, [title, icon]]) => {
    const observed = stream.roles?.[key]
    const state = Object.hasOwn(roleStates, observed) ? observed : 'unknown'
    return { key, title, icon, label: roleStates[state], live: !!fresh && state === 'running' }
  })
  return { events, nodes, linked, moving: nodes.some(node => node.live) }
}

// A poll can reorder the rail while its radios are in use. Keep the existing sequence
// until focus leaves it; labels, event evidence and verification status still update.
function orderedChoices(choices, focusOrder) {
  if (!focusOrder) return choices
  const remaining = new Map(choices.map(item => [item.key, item]))
  const pinned = []
  for (const key of focusOrder) {
    if (remaining.has(key)) pinned.push(remaining.get(key))
    remaining.delete(key)
  }
  return [...pinned, ...remaining.values()]
}

function revealSelected(row) {
  const rail = row?.parentElement
  if (!rail?.clientHeight) return // The mobile picker doesn’t have a visible rail to scroll.
  const item = row.getBoundingClientRect()
  const viewport = rail.getBoundingClientRect()
  // Returning from a linked ticket should reveal the selection without scrolling the whole page.
  if (item.top < viewport.top) rail.scrollTop += item.top - viewport.top
  else if (item.bottom > viewport.bottom) rail.scrollTop += item.bottom - viewport.bottom
}

export function createExecution({ h, useId, useState, Button, Icon, stamp }) {
  const { motion } = createFlowGraphic({ h, Icon })
  const titleFor = (t, item) => item.title || t(item.ticketId ? 'untitledTrace' : 'routerTrace')

  function TraceState({ t, group }) {
    return h('span', { className: 'sa-trace-state', 'data-group': group },
      h('span', { className: 'sa-trace-state-dot', 'aria-hidden': true }), t(choiceStates[group]))
  }

  function TracePicker({ t, id, choices, choice, onChoose, ready }) {
    const [focusOrder, setFocusOrder] = useState(null)
    const name = `${id}-trace-pick`
    const detail = `${id}-trace-detail`
    const option = item => h('option', { key: item.key, value: item.key }, [titleFor(t, item), item.ticket?.workspaceLabel,
      item.stream && stamp(item.at, 'precise')?.props.children].filter(Boolean).join(' · '))
    return h('div', { className: 'sa-trace-picker' },
      h('div', { className: 'sa-trace-rail' },
        h('header', { className: 'sa-trace-rail-head' },
          h('h3', { id: `${id}-trace-label` }, t('selectTrace')),
          h('span', { className: 'sa-trace-count', 'aria-hidden': true }, choices.length)),
        h('div', { className: 'sa-trace-options', role: 'radiogroup', 'aria-labelledby': `${id}-trace-label`, 'aria-controls': detail,
          onFocus: event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusOrder(choices.map(item => item.key))
          },
          onBlur: event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusOrder(null)
          },
        }, orderedChoices(choices, focusOrder).map(item => {
          const title = titleFor(t, item)
          const time = item.stream && stamp(item.at, 'precise')
          const checked = choice?.key === item.key
          return h('label', { className: 'sa-trace-choice', key: item.key, ref: checked ? revealSelected : undefined },
            h('input', { className: 'sa-trace-radio', type: 'radio', name, value: item.key, checked,
              onChange: event => { if (event.target.checked) onChoose(item.key) } }),
            h('span', { className: 'sa-trace-option' },
              h('bdi', { className: 'sa-trace-title', title }, title),
              item.ticket?.workspaceLabel && h('bdi', { className: 'sa-trace-workspace', title: item.ticket.workspaceLabel }, item.ticket.workspaceLabel),
              ready && h('span', { className: 'sa-trace-option-meta' }, h(TraceState, { t, group: item.group }), time)))
        }))),
      h('label', { className: 'sa-trace-select' }, t('selectTrace'),
        h('select', { value: choice?.key ?? '', 'aria-controls': detail, onChange: event => onChoose(event.target.value) },
          !choice && h('option', { value: '', disabled: true }, t('chooseTrace')),
          ready ? choiceGroups.map(key => {
            const items = choices.filter(item => item.group === key)
            return items.length > 0 && h('optgroup', { key, label: t(key) }, items.map(option))
          }) : choices.map(option))))
  }

  function RoleGraph({ t, id, flow, paused, setPaused, fresh }) {
    const graphic = `${id}-role-association`
    return h('section', { className: 'sa-role-strip', 'aria-labelledby': `${id}-roles` },
      h('div', { className: 'sa-role-strip-head' },
        h('div', null, h('h4', { id: `${id}-roles` }, t(fresh ? 'currentRoles' : 'lastKnownRoles')),
          h('p', { className: 'sa-meta' }, t('rolesIntro'))),
        motion({ t, graphic, moving: flow.moving, paused, setPaused })),
      // The static line denotes shared ticket association. It is not a transfer or a recorded event.
      h('ul', { id: graphic, className: 'sa-role-association', role: 'list', 'aria-label': t('executionRoles'),
        'data-linked': flow.linked || undefined, 'data-paused': (flow.moving && paused) || undefined },
      flow.nodes.map(node => h('li', { key: node.key, className: 'sa-role-node', 'data-node': node.key, 'data-live': node.live || undefined },
        h(Icon, { name: node.icon, size: 16 }),
        h('span', { className: 'sa-role-node-text' }, h('strong', null, t(node.title)), h('span', null, t(node.label))),
        h('span', { className: 'sa-role-signal', 'aria-hidden': true })))))
  }

  function Timeline({ t, id, events }) {
    return h('section', { className: 'sa-execution-log', 'aria-labelledby': `${id}-log` },
      h('header', { className: 'sa-execution-log-head' },
        h('h4', { id: `${id}-log` }, t('roleHistory')), events.length > 0 && h('p', { className: 'sa-meta' }, t('historyOrder'))),
      events.length === 0 ? h('p', { className: 'sa-meta sa-execution-log-empty' }, t('historyEmpty'))
        : h('table', { className: 'sa-execution-events', 'aria-labelledby': `${id}-log` },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col', 'aria-sort': 'descending' }, t('historyTime')),
            h('th', { scope: 'col' }, t('historyRole')), h('th', { scope: 'col' }, t('historyEvent')))),
          h('tbody', null, events.map(event => h('tr', { key: event.id },
            h('td', null, stamp(event.at, 'precise')),
            h('td', null, h('span', { className: 'sa-execution-role' }, h(Icon, { name: roleNames[event.role][1], size: 14 }),
              h('span', null, t(roleNames[event.role][0])))),
            h('td', null, t(event.label)))))))
  }

  return function Execution({ t, activity, choices, choice, expectedChoice, onChoose, onTicket, ticketLink, headingRef, paused, setPaused }) {
    const id = useId()
    const stream = choice?.stream
    const flow = stream && projectActivity(stream, activity.verified)
    const loading = !activity.ready && activity.loading && !activity.failure
    const showDetail = choice || flow || loading || activity.ready
    return h('section', { className: 'sa-execution', 'aria-labelledby': `${id}-heading` },
      h('header', { className: 'sa-view-heading' },
        h('h2', { id: `${id}-heading`, ref: headingRef, tabIndex: -1 }, t('executionTab')),
        h('p', { className: 'sa-meta' }, t('executionIntro'))),
      activity.ready && activity.value.limited && h('p', { className: 'sa-meta sa-execution-limited' }, t('activityLimited')),
      h('div', { className: 'sa-execution-layout', 'data-has-picker': (choices.length > 0 && !!showDetail) || undefined },
        choices.length > 0 && h(TracePicker, { t, id, choices, choice, onChoose, ready: activity.ready }),
        showDetail && h('section', { id: `${id}-trace-detail`, className: 'sa-trace-detail',
          'aria-labelledby': choice ? `${id}-selected-trace` : undefined },
        choice && h('header', { className: 'sa-trace-detail-head' },
          h('div', { className: 'sa-trace-detail-title' },
            h('h3', { id: `${id}-selected-trace`, dir: 'auto' }, titleFor(t, choice)),
            h('div', { className: 'sa-trace-detail-meta' },
              activity.ready && h(TraceState, { t, group: choice.group }),
              choice.ticket?.workspaceLabel && h('bdi', { className: 'sa-meta' }, choice.ticket.workspaceLabel),
              flow?.events[0] && h('span', { className: 'sa-meta' }, h('span', { className: 'sa-sr-only' }, t('lastActivity')), stamp(flow.events[0].at, 'precise')))),
          choice.ticket && h('div', { ref: ticketLink }, h(Button, { icon: 'desk', onClick: () => onTicket(choice.ticket.id) }, t('openRelatedTicket')))),
        flow ? h('div', null,
          h(RoleGraph, { t, id, flow, paused, setPaused, fresh: activity.verified }),
          h(Timeline, { t, id, events: flow.events }))
          : loading ? h('p', { className: 'sa-meta sa-trace-empty', role: 'status' }, t('loadingActivity'))
            : activity.ready && h('div', { className: 'sa-trace-empty' },
              h(choice ? 'h4' : 'h3', null, t(choice || expectedChoice ? 'traceUnavailable' : 'noTraces')),
              h('p', { className: 'sa-meta' }, t(choice ? 'traceUnavailableBody' : expectedChoice ? 'missingSelection' : 'noTracesBody'))))))
  }
}
