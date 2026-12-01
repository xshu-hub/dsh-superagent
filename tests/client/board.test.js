import assert from 'node:assert/strict'
import test from 'node:test'
import { boardLanes, createBoard, laneForTicket } from '../../src/client/board.js'

const defaults = ['active', 'waiting', 'needs-review', 'ended']
const updatedAt = '2026-11-30T02:01:00.000Z'
const stub = (id, status, extra) => ({ id, status, title: `Ticket ${id}`, ...extra })
const all = tree => Array.isArray(tree) ? tree.flatMap(all) : tree && typeof tree === 'object' ? [tree, ...all(tree.children)] : []
const text = tree => Array.isArray(tree) ? tree.map(text).join(' ') : tree && typeof tree === 'object' ? text(tree.children)
  : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : ''

function render(tickets, props = {}) {
  const h = (type, attributes, ...children) => typeof type === 'function' ? type({ ...attributes, children })
    : { type, props: attributes ?? {}, children }
  let ids = 0
  const Board = createBoard({ h, Icon: ({ name }) => h('svg', { name, 'aria-hidden': true }),
    Status: ({ ticket }) => h('span', { 'data-status': ticket.status }, ticket.status === 'stopping' && ticket.executionUncertain
      ? 'stoppingUnknown' : ticket.status),
    shortStamp: value => value ? h('time', { dateTime: value }, 'Nov 30') : null,
    useId: () => `card-${ids++}` })
  return Board({ t: key => key, tickets, onOpen() {}, rememberCard: () => () => {}, ...props })
}

const lanesIn = tree => all(tree).filter(node => node.type === 'section')
const cardsIn = tree => all(tree).filter(node => node.type === 'button')
const hasClass = (node, name) => node.props.className?.split(' ').includes(name)
const byClass = (tree, name) => all(tree).find(node => hasClass(node, name))
const countsIn = tree => all(tree).filter(node => hasClass(node, 'sa-lane-board-count')).map(node => node.children[0])
const referenceTargets = (tree, attribute) => tree.props[attribute].split(' ').map(id => all(tree).find(node => node.props.id === id))

test('classifies all known statuses; errors, uncertainty and unknown statuses cannot look active', () => {
  for (const [status, lane] of [
    ['queued', 'active'], ['running', 'active'], ['stopping', 'active'], ['waiting', 'waiting'], ['needs-review', 'needs-review'],
    ['completed', 'ended'], ['stopped', 'ended'], ['blocked', 'exceptional'], ['future', 'exceptional'],
    ['__proto__', 'exceptional'], [undefined, 'exceptional'],
  ]) {
    assert.equal(laneForTicket({ status }), lane)
    assert.equal(laneForTicket({ status, executionUncertain: true }), 'exceptional')
  }
  assert.equal(laneForTicket({ status: 'stopping', executionUncertain: false }), 'active')
})

test('default lanes always exist; only exceptional tickets add a lane and every ticket appears once', () => {
  assert.deepEqual(boardLanes([]).map(lane => lane.key), defaults)
  const tickets = Object.freeze([
    stub('a', 'running'), stub('b', 'blocked'), stub('c', 'queued'), stub('d', 'completed'), stub('e', 'future'),
    stub('f', 'needs-review'), stub('g', 'stopping', { executionUncertain: true }), stub('h', 'waiting'), stub('i', 'stopped'),
  ])
  const lanes = boardLanes(tickets)
  assert.deepEqual(lanes.map(lane => lane.key), [...defaults, 'exceptional'])
  assert.deepEqual(lanes.map(lane => lane.tickets.map(ticket => ticket.id)), [['a', 'c'], ['h'], ['f'], ['d', 'i'], ['b', 'e', 'g']])
  assert.strictEqual(lanes[0].tickets[0], tickets[0])
  assert.deepEqual(boardLanes(tickets.slice(0, 1)).map(lane => lane.key), defaults)
})

test('renders named lanes, accessible card refs and compact metadata without adding drag or edit actions', () => {
  const active = stub('sa-e304ae49-1221-4321-8221-f3233a143296', 'running', {
    title: 'Read real report', objective: 'Reconcile the printed figures', workspaceLabel: 'Research', updatedAt,
  })
  const blocked = stub('blocked-1', 'blocked', { workspaceId: 'wksp-2', executionUncertain: true })
  const stopped = stub('stopping-1', 'stopping', { executionUncertain: true })
  const rendered = render([active, blocked, stopped])
  const lanes = lanesIn(rendered)
  assert.equal(render([active]).props['data-exceptional'], undefined)
  assert.equal(rendered.props['data-exceptional'], true)
  assert.deepEqual(lanes.map(lane => lane.props['aria-label']), [
    'boardLaneActive', 'boardLaneWaiting', 'boardLaneNeedsReview', 'boardLaneEnded', 'boardLaneExceptional',
  ])
  assert.deepEqual(countsIn(rendered), [1, 0, 0, 0, 2])
  const [heading, list] = lanes[0].children
  assert.equal(heading.type, 'h3')
  assert.equal(heading.children[0].props['aria-hidden'], true)
  assert.equal(list.type, 'ul')
  assert.equal(list.props.role, 'list')
  assert.equal(list.children[0][0].type, 'li')
  const cards = cardsIn(rendered)
  assert.equal(cards.length, 3)
  assert.deepEqual(cards.map(card => card.props.type), ['button', 'button', 'button'])
  assert(cards.every(card => !card.props.draggable && !card.props.onDragStart))
  const [ref, title] = referenceTargets(cards[0], 'aria-labelledby')
  assert.equal(text(ref), 'sa-e304ae49')
  assert.equal(ref.props.title, active.id)
  assert.equal(text(title), active.title)
  const [state, context, footer] = referenceTargets(cards[0], 'aria-describedby')
  assert.equal(text(state).trim(), 'running')
  assert.match(text(context), /objective: .*Reconcile the printed figures/)
  assert.equal(text(footer), 'Research Nov 30')
  assert.equal(footer.children[1].type, 'time')
  assert.equal(footer.children[1].props.dateTime, updatedAt)
  assert.equal(text(byClass(cards[1], 'sa-lane-board-uncertain')), 'flowUnknown')
  assert.match(text(referenceTargets(cards[1], 'aria-describedby')), /blocked.*flowUnknown.*wksp-2/)
  assert.match(text(referenceTargets(cards[2], 'aria-describedby')), /stoppingUnknown/)
  assert(cards.slice(1).every(card => !all(card).some(node => node.type === 'time')))
  const ids = all(rendered).map(node => node.props.id).filter(Boolean)
  assert.equal(new Set(ids).size, ids.length)
  assert(lanes.slice(1, 4).every(lane => text(lane.children[1]) === 'boardEmptyLane'))
})

test('shows current context instead of repeated title text or stale worker material', () => {
  const theme = '纸鸢 · 签到简报'
  const rows = [
    stub('waiting', 'waiting', { question: { text: '   Which   entrance stays open after 8? \n Follow-up' }, objective: 'Old objective' }),
    stub('review', 'needs-review', { title: theme, candidate: { report: '# 纸鸢：签到简报\n\n## 内容\n- 北门有登记台。\n行程稍后公布。' } }),
    stub('accepted', 'completed', { candidate: { report: 'Actual accepted report' }, objective: 'Old objective' }),
    stub('stopped', 'stopped', { candidate: { report: 'Report from an old attempt' }, objective: 'Original objective' }),
    stub('fallback', 'waiting', { title: 'Ticket again', question: { text: '  > Ticket again！' }, objective: 'Current objective' }),
    stub('empty', 'running', { title: 'Run it', objective: '# RUN it.' }),
    stub('long', 'running', { objective: '𠀋'.repeat(144), title: 'Long objective' }),
  ]
  const cards = new Map(cardsIn(render(rows)).map(card => [text(byClass(card, 'sa-lane-board-ref')), card]))
  const preview = key => text(byClass(cards.get(key), 'sa-lane-board-preview'))
  assert.equal(preview('waiting'), 'Which entrance stays open after 8?')
  assert.equal(preview('review'), '北门有登记台。')
  assert.equal(preview('accepted'), 'Actual accepted report')
  assert.equal(preview('stopped'), 'Original objective')
  assert.equal(preview('fallback'), 'Current objective')
  assert.equal(preview('empty'), '')
  assert.deepEqual(referenceTargets(cards.get('empty'), 'aria-describedby'), [byClass(cards.get('empty'), 'sa-lane-board-state')])
  assert.equal(preview('long'), `${'𠀋'.repeat(140)}…`)
})

test('keeps exact status accessible when the lane already communicates it visually', () => {
  const tree = render(['queued', 'stopping', 'waiting', 'needs-review', 'completed', 'stopped', 'blocked', 'unknown'].map(status => stub(status, status)))
  for (const card of cardsIn(tree)) {
    const state = byClass(card, 'sa-lane-board-state')
    const status = text(state).trim()
    assert.equal(Boolean(hasClass(state, 'sa-sr-only')), ['waiting', 'needs-review', 'blocked'].includes(status), status)
    assert.equal(referenceTargets(card, 'aria-describedby')[0], state)
  }
})

test('card activation forwards the original ticket, and ref factories attach to real buttons and sections', () => {
  const item = stub('review-1', 'needs-review')
  const cardRefs = new Map(), laneRefs = new Map(), opened = []
  const refFactory = map => key => node => node ? map.set(key, node) : map.delete(key)
  const tree = render([item], { onOpen: ticket => opened.push(ticket), rememberCard: refFactory(cardRefs), refForLane: refFactory(laneRefs) })
  const button = all(tree).find(node => node.type === 'button')
  const section = lanesIn(tree).find(lane => lane.props['data-lane'] === 'needs-review')
  assert.equal(section.props.tabIndex, -1)
  const buttonNode = {}, sectionNode = {}
  button.props.ref(buttonNode)
  section.props.ref(sectionNode)
  assert.strictEqual(cardRefs.get(item.id), buttonNode)
  assert.strictEqual(laneRefs.get('needs-review'), sectionNode)
  button.props.onClick()
  assert.strictEqual(opened[0], item)
  button.props.ref(null)
  section.props.ref(null)
  assert.equal(cardRefs.size + laneRefs.size, 0)
  assert(lanesIn(render([])).every(lane => lane.props.ref === undefined && lane.props.tabIndex === undefined))
})
