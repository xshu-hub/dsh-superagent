import assert from 'node:assert/strict'
import test from 'node:test'
import { createExecution, executionChoices, projectActivity, ticketChoiceKey } from '../../src/client/execution.js'
import { executionStyles } from '../../src/client/execution-styles.js'
import { en, zh } from '../../src/client/locales.js'

const older = '2026-11-30T02:00:00.000Z'
const newer = '2026-11-30T02:01:00.000Z'
const point = (id, role, kind, at = older) => ({ id, role, kind, at })
const ticket = { id: 't', title: 'Readable title', workspaceLabel: 'Reporting team', status: 'running', updatedAt: newer }
const stream = { id: 't', ticketId: 't', title: 'Snapshot title', updatedAt: newer, roles: { router: 'idle', worker: 'running' },
  events: [point('a', 'router', 'dispatch-confirmed'), point('b', 'worker', 'turn-started', newer)] }
const router = { id: 'router:opaque-session', roles: { router: 'running', worker: 'unknown' }, events: [], updatedAt: older }

function walk(tree) {
  if (Array.isArray(tree)) return tree.flatMap(walk)
  return tree && typeof tree === 'object' ? [tree, ...walk(tree.children)] : [tree]
}
function renderer() {
  let state = null
  const h = (type, attributes, ...children) => typeof type === 'function' ? type({ ...attributes, children }) : { type, props: attributes ?? {}, children }
  const Execution = createExecution({ h, Icon: () => null, Button: props => h('button', props, ...props.children),
    useId: () => 'test', useState: () => [state, next => { state = next }],
    stamp: value => value ? { type: 'time', props: { dateTime: value, children: value }, children: [value] } : null })
  return (activity, choice, props = {}) => walk(Execution({ t: key => key, activity, choice, choices: choice ? [choice] : [], ...props }))
}
const render = (...args) => renderer()(...args)
const byClass = (tree, name) => tree.find(value => value?.props?.className === name)
const byType = (tree, type) => tree.filter(value => value?.type === type)
const live = tree => tree.filter(value => value?.props?.['data-live'])
const radios = tree => byType(tree, 'input').filter(input => input.props.type === 'radio')

function snapshot({ verified = true, streams = [stream], limited = false } = {}) {
  return { verified, ready: true, value: { streams, limited } }
}

test('choices join by public ticket ID, retain unlinked Router activity and never use ticket state as a trace', () => {
  const old = { ...ticket, id: 'old', title: 'Old report' }
  const choices = executionChoices([router, stream], [old, ticket])
  assert.deepEqual(choices.map(({ key, title }) => [key, title]), [
    [ticketChoiceKey(ticket.id), ticket.title], ['stream:router:opaque-session', null], [ticketChoiceKey(old.id), old.title],
  ])
  assert.equal(choices[0].stream, stream)
  assert.equal(choices[2].stream, null)
  assert.equal(projectActivity(router, true).linked, false)
  assert.deepEqual(projectActivity(router, true).nodes.map(({ key, live }) => [key, live]), [['router', true]])
  const placeholder = { id: old.id, ticketId: old.id, roles: { router: 'unknown', worker: 'unknown' },
    events: [point('invalid', 'worker', 'turn-started', 'later')], updatedAt: newer }
  assert.equal(executionChoices([placeholder], [old], true)[0].stream, null)
  assert.deepEqual(executionChoices([router, { ...stream, roles: { router: 'idle', worker: 'idle' } }], [old, ticket], true).map(item => item.group),
    ['traceGroupRunning', 'traceGroupRecorded', 'traceGroupUnavailable'])
})

test('timeline uses recorded events only, orders actual timestamps and labels unknown event kinds', () => {
  const recorded = [...stream.events, point('c', 'router', '__proto__'), point('invalid', 'worker', 'turn-started', 'later'),
    point('', 'router', 'dispatch-confirmed')]
  const flow = projectActivity({ ...stream, events: recorded }, true)
  assert.deepEqual(flow.events.map(({ id, role, label }) => [id, role, label]), [
    ['b', 'worker', 'eventTurnStarted'], ['a', 'router', 'eventDispatchConfirmed'], ['c', 'router', 'eventUnknown'],
  ])
  for (const { label } of [...flow.nodes, ...flow.events]) assert(en[label] && zh[label])
  assert.deepEqual(projectActivity({ ...stream, events: [] }, true).events, [])
  assert.deepEqual(projectActivity({ ...router, events: [point('b', 'worker', 'turn-started')] }, true).events, [])

  const [choice] = executionChoices([stream], [ticket], true)
  const tree = render(snapshot(), choice)
  const table = byClass(tree, 'sa-execution-events')
  assert.equal(table.type, 'table')
  assert.equal(table.props['aria-labelledby'], byType(tree, 'h4').find(header => header.children.includes('roleHistory')).props.id)
  const columns = byType(walk(table), 'th')
  assert.deepEqual(columns.map(column => [column.props.scope, column.children[0]]), [
    ['col', 'historyTime'], ['col', 'historyRole'], ['col', 'historyEvent'],
  ])
  assert.equal(columns[0].props['aria-sort'], 'descending')
  const body = walk(byType(walk(table), 'tbody')[0])
  assert.deepEqual(byType(body, 'time').map(value => value.props.dateTime), [newer, older])
  assert.deepEqual(byType(body, 'td').filter((_, index) => index % 3 === 2).map(value => value.children[0]), ['eventTurnStarted', 'eventDispatchConfirmed'])
  assert(body.includes('flowWorker') && body.includes('roleRouter'))
  for (const label of ['historyTime', 'historyRole', 'historyEvent']) assert(en[label] && zh[label])
})

test('desktop radios and the narrow select use one controlled selection and a shared details target', () => {
  const [choice, unlinked] = executionChoices([router, stream], [ticket], true)
  let requested
  const props = { choices: [choice, unlinked], onChoose: key => { requested = key } }
  const tree = render(snapshot(), choice, props)
  const group = tree.find(value => value?.props?.role === 'radiogroup')
  const [select] = byType(tree, 'select')
  const detail = byClass(tree, 'sa-trace-detail')
  assert.equal(group.props['aria-controls'], detail.props.id)
  assert.equal(select.props['aria-controls'], detail.props.id)
  assert.equal(select.props.value, choice.key)
  assert.equal(byType(tree, 'h3').find(header => header.props.id === detail.props['aria-labelledby']).children[0], ticket.title)
  const radio = radios(tree)
  assert.deepEqual(radio.map(i => i.props.checked), [true, false])
  assert.equal(radio[0].props.name, radio[1].props.name)
  assert.equal(radio[0].props.tabIndex, undefined)  // Browser handles the radio group's keyboard behavior.
  const [selectedRow, otherRow] = byType(tree, 'label')
  const scroll = { clientHeight: 100, scrollTop: 0, getBoundingClientRect: () => ({ top: 100, bottom: 200 }) }
  assert.equal(otherRow.props.ref, undefined)
  selectedRow.props.ref({ parentElement: scroll, getBoundingClientRect: () => ({ top: 240, bottom: 300 }) })
  assert.equal(scroll.scrollTop, 100) // Restoring a trace reveals it locally rather than moving the page.
  radio[1].props.onChange({ target: { checked: false } })
  assert.equal(requested, undefined)
  radio[1].props.onChange({ target: { checked: true } })
  assert.equal(requested, unlinked.key)
  select.props.onChange({ target: { value: choice.key } })
  assert.equal(requested, choice.key)
  assert(!tree.some(value => typeof value === 'string' && value.includes(router.id)))
  assert(tree.includes('Reporting team'))
  for (const label of ['traceStateRunning', 'traceStateRecorded', 'traceStateUnavailable']) assert(en[label] && zh[label])
  assert.match(executionStyles, /\.sa-trace-rail \{ display: none; \}/)
  assert.match(executionStyles, /@container sa-workbench \(min-width: 720px\) \{[^}]+\}\s*\.sa-workbench \.sa-trace-select \{ display: none; \}\s*\.sa-workbench \.sa-trace-rail \{ display: block; \}/)
})

test('polls do not reorder the focused rail, but do update its provenance and reveal newly observed choices', () => {
  const render = renderer()
  const [first, second] = executionChoices([router, stream], [ticket], true)
  const [third] = executionChoices([], [{ ...ticket, id: 'third' }], false)
  const control = { currentTarget: { contains: target => target === 'another radio' } }
  const groupOf = tree => tree.find(value => value?.props?.role === 'radiogroup')
  const firstTree = render(snapshot(), first, { choices: [first, second] })
  groupOf(firstTree).props.onFocus({ ...control, relatedTarget: null })
  const recorded = { ...first, group: 'traceGroupRecorded' }
  const during = render(snapshot(), recorded, { choices: [third, second, recorded] })
  assert.deepEqual(radios(during).map(input => input.props.value), [first.key, second.key, third.key])
  assert(during.includes('traceStateRecorded'))
  groupOf(during).props.onBlur({ ...control, relatedTarget: 'another radio' })
  assert.deepEqual(radios(render(snapshot(), recorded, { choices: [third, second, recorded] })).map(input => input.props.value), [first.key, second.key, third.key])
  groupOf(during).props.onBlur({ ...control, relatedTarget: null })
  assert.deepEqual(radios(render(snapshot(), recorded, { choices: [third, second, recorded] })).map(input => input.props.value), [third.key, second.key, first.key])
})

test('verified association pulses only running roles, preserves the animation preference, and keeps cached roles static', () => {
  const [choice] = executionChoices([stream], [ticket], true)
  const ticketLink = {}
  let paused = false
  let linked = null
  const props = { get paused() { return paused }, setPaused: change => { paused = change(paused) }, onTicket: id => { linked = id }, ticketLink }
  const current = render(snapshot({ limited: true }), choice, props)
  const graph = byClass(current, 'sa-role-association')
  const animation = byClass(current, 'sa-button sa-quiet sa-flow-motion')
  assert.equal(animation.type, 'button')
  assert.equal(animation.props['aria-controls'], graph.props.id)
  assert.equal(graph.props['data-linked'], true)
  assert.deepEqual(live(current).map(node => [node.type, node.props['data-node']]), [['li', 'worker']])
  assert(current.includes('activityLimited'))
  assert(current.includes('currentRoles'))
  const link = current.find(node => node?.type === 'button' && node.children.includes('openRelatedTicket'))
  assert.equal(current.find(node => node?.props?.ref === ticketLink).children[0], link)
  link.props.onClick()
  assert.equal(linked, ticket.id)
  animation.props.onClick()
  const after = render(snapshot(), choice, props)
  assert.equal(byClass(after, 'sa-role-association').props['data-paused'], true)
  assert(after.includes('resumeMotion'))
  const [cachedChoice] = executionChoices([stream], [ticket], false)
  const cached = render(snapshot({ verified: false }), cachedChoice, props)
  assert.equal(live(cached).length, 0)
  assert(!cached.includes('traceStateRunning'))
  const stopped = byClass(cached, 'sa-button sa-quiet sa-flow-motion')
  assert.equal(stopped.props['data-moving'], undefined)
  assert.equal(stopped.props['aria-disabled'], true)
  assert(stopped.children.includes('motionInactive'))
  stopped.props.onClick()
  assert.equal(paused, true)
  assert(cached.includes('lastKnownRoles'))
  assert(cached.includes('eventTurnStarted'))
  const idle = render(snapshot(), { ...choice, stream: { ...stream, roles: { router: 'idle', worker: 'idle' } } }, props)
  assert.equal(live(idle).length, 0)
  assert(idle.includes('eventTurnStarted'))
  assert.match(executionStyles, /prefers-reduced-motion: no-preference[\s\S]+\[data-live\][\s\S]+animation: sa-trace-signal/)
  assert.match(executionStyles, /\[data-paused\] .sa-role-signal::after \{ animation-play-state: paused; \}/)
})

test('missing or empty execution stays distinct from loading, failure, and an old running ticket', () => {
  const [choice] = executionChoices([], [ticket])
  const historical = render(snapshot({ streams: [] }), choice)
  assert(historical.includes('traceUnavailable'))
  assert(!historical.includes('roleHistory'))
  assert.equal(live(historical).length, 0)
  assert.equal(byType(historical, 'time').length, 0) // Ticket update metadata is not execution evidence.
  assert(render(snapshot({ streams: [] }), undefined).includes('noTraces'))
  const missing = render(snapshot({ streams: [] }), undefined, { choices: [choice], expectedChoice: 'ticket:missing' })
  assert(missing.includes('missingSelection'))
  assert.equal(radios(missing)[0].props.checked, false)
  assert.equal(byType(missing, 'select')[0].props.value, '')
  const loading = render({ ready: false, loading: true }, choice)
  assert(loading.includes('loadingActivity'))
  assert(!loading.includes('traceStateUnavailable'))
  const failure = render({ ready: false, loading: true, failure: { key: 'activityUnavailable' } }, choice)
  assert(!failure.includes('loadingActivity') && !failure.includes('traceUnavailable'))
  const [activeRouter] = executionChoices([router], [], true)
  const unlinked = render(snapshot({ streams: [router] }), activeRouter)
  assert(unlinked.includes('historyEmpty'))
  assert(!unlinked.includes('flowWorker'))
  assert(!unlinked.includes('openRelatedTicket'))
  assert.equal(byClass(unlinked, 'sa-role-association').props['data-linked'], undefined)
})
