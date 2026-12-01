const definitions = [
  ['active', 'boardLaneActive', 'active'],
  ['waiting', 'boardLaneWaiting', 'flowBubble'],
  ['needs-review', 'boardLaneNeedsReview', 'flowReviewMark'],
  ['ended', 'boardLaneEnded', 'ended'],
  ['exceptional', 'boardLaneExceptional', 'attention'],
]

export function laneForTicket(ticket) {
  if (ticket.executionUncertain === true) return 'exceptional'
  switch (ticket.status) {
    case 'queued':
    case 'running':
    case 'stopping':
      return 'active'
    case 'waiting':
      return 'waiting'
    case 'needs-review':
      return 'needs-review'
    case 'completed':
    case 'stopped':
      return 'ended'
    default:
      return 'exceptional'
  }
}

export function boardLanes(tickets) {
  const lanes = definitions.map(([key, label, icon]) => ({ key, label, icon, tickets: [] }))
  const byKey = new Map(lanes.map(lane => [lane.key, lane.tickets]))
  for (const ticket of tickets) byKey.get(laneForTicket(ticket)).push(ticket)
  if (!lanes.at(-1).tickets.length) lanes.pop()
  return lanes
}

const comparable = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '')

function excerpt(value, title, preferBody) {
  if (typeof value !== 'string') return undefined
  let heading
  for (const raw of value.split(/\r?\n/u)) {
    const line = raw.trim().replace(/\s+/gu, ' ')
    const isHeading = /^#{1,6} /u.test(line)
    const content = line.replace(/^(?:(?:#{1,6}|[-+*]|\d+[.)]) |(?:> ?)+)/u, '')
    const normalized = comparable(content)
    if (!normalized || normalized === title) continue
    // Keep spoken previews short as well as clamping their visual presentation.
    const head = content.match(/^.{1,140}/u)[0]
    const summary = head.length < content.length ? `${head.trimEnd()}…` : head
    if (!preferBody || !isHeading) return summary
    heading ??= summary
  }
  return heading
}

function contextFor(ticket) {
  const title = typeof ticket.title === 'string' ? comparable(ticket.title) : ''
  if (ticket.status === 'waiting') {
    const text = excerpt(ticket.question?.text, title)
    if (text) return { label: 'question', text }
  }
  if (ticket.status === 'needs-review' || ticket.status === 'completed') {
    const text = excerpt(ticket.candidate?.report, title, true)
    if (text) return { label: 'report', text }
  }
  const text = excerpt(ticket.objective, title)
  return text && { label: 'objective', text }
}

const statusInLaneLabel = new Set(['waiting', 'needs-review', 'blocked'])

export function createBoard({ h, Icon, Status, shortStamp, useId }) {
  function Card({ t, ticket, onOpen, rememberCard }) {
    const id = useId()
    const workspace = ticket.workspaceLabel || ticket.workspaceId
    const time = shortStamp(ticket.updatedAt, t)
    const context = contextFor(ticket)
    const uncertain = ticket.executionUncertain === true && ticket.status !== 'stopping'
    const quietStatus = statusInLaneLabel.has(ticket.status) && !uncertain
    const status = h(Status, { t, ticket })
    const meta = workspace || time
    const description = [`${id}-state`, context && `${id}-context`, meta && `${id}-meta`].filter(Boolean).join(' ')
    return h('li', { className: 'sa-lane-board-item' },
      h('button', { type: 'button', className: 'sa-lane-board-card', ref: rememberCard(ticket.id),
        'aria-labelledby': `${id}-ref ${id}-title`, 'aria-describedby': description, onClick: () => onOpen(ticket) },
        h('span', { className: 'sa-lane-board-card-head' },
          h('bdi', { className: 'sa-lane-board-ref', id: `${id}-ref`, title: ticket.id }, ticket.id.slice(0, 11)),
          h('span', { className: `sa-lane-board-state${quietStatus ? ' sa-sr-only' : ''}`, id: `${id}-state` },
            uncertain ? h('span', { className: 'sa-sr-only' }, status) : status,
            uncertain && h('span', { className: 'sa-lane-board-uncertain' }, t('flowUnknown')))),
        h('span', { className: 'sa-lane-board-title', id: `${id}-title`, dir: 'auto', title: ticket.title }, ticket.title),
        context && h('span', { id: `${id}-context`, className: 'sa-lane-board-context' },
          h('span', { className: 'sa-sr-only' }, `${t(context.label)}: `),
          h('span', { className: 'sa-lane-board-preview', dir: 'auto' }, context.text)),
        meta && h('span', { className: 'sa-lane-board-meta sa-meta', id: `${id}-meta` },
          workspace && h('bdi', { title: workspace }, workspace), time)))
  }

  return function Board({ t, tickets, onOpen, rememberCard, refForLane }) {
    const lanes = boardLanes(tickets)
    return h('div', { className: 'sa-lane-board', 'data-exceptional': lanes.at(-1).key === 'exceptional' || undefined }, lanes.map(lane => {
      const label = t(lane.label)
      const ref = refForLane?.(lane.key)
      return h('section', { key: lane.key, 'data-lane': lane.key, 'aria-label': label, ref, tabIndex: ref ? -1 : undefined },
        h('h3', { className: 'sa-lane-board-heading' }, h(Icon, { name: lane.icon, size: 16 }),
          h('span', { className: 'sa-lane-board-label' }, label), h('span', { className: 'sa-lane-board-count' }, lane.tickets.length)),
        lane.tickets.length
          ? h('ul', { className: 'sa-lane-board-stack', role: 'list' }, lane.tickets.map(ticket =>
              h(Card, { key: ticket.id, t, ticket, onOpen, rememberCard })))
          : h('p', { className: 'sa-lane-board-empty sa-meta' }, t('boardEmptyLane')))
    }))
  }
}
