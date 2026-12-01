import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient, PRIMARY_VIEWS, primaryDestination } from '../../src/client/index.js'
import { createDetail } from '../../src/client/detail.js'
import { createCanvas, projectFlow } from '../../src/client/canvas.js'
import { canvasStyles } from '../../src/client/canvas-styles.js'
import { en, zh } from '../../src/client/locales.js'
import { describeFailure, filterTickets, groupFor, returnTargets, ticketNavigation } from '../../src/client/model.js'
import { contribution } from '../../src/remote/client.js'

const row = (id, status, more = {}) => ({ id, status, version: 1, title: 'Same title', objective: 'Monthly report', workspaceId: 'alpha', updatedAt: '2026-11-29T06:00:00Z', ...more })

test('three localized primary tabs support wrapping and directional keyboard movement', () => {
  assert.deepEqual(PRIMARY_VIEWS.map(([, label]) => zh[label]), ['任务看板', '工单列表', '运行路由'])
  for (const [, label] of PRIMARY_VIEWS) assert(en[label])
  assert.equal(primaryDestination('board', 'ArrowRight'), 'list')
  assert.equal(primaryDestination('list', 'ArrowRight'), 'execution')
  assert.equal(primaryDestination('execution', 'ArrowRight'), 'board')
  assert.equal(primaryDestination('board', 'ArrowRight', true), 'execution')
  assert.equal(primaryDestination('execution', 'Home'), 'board')
  assert.equal(primaryDestination('board', 'End'), 'execution')
  assert.equal(primaryDestination('board', 'Tab'), undefined)
})

test('the native entry stays in the heading outside all three tabs and the panel remembers its view', async () => {
  const slots = []
  let hooks, index = 0
  const useState = value => {
    const i = index++
    if (!(i in hooks)) hooks[i] = value
    return [hooks[i], update => { hooks[i] = typeof update === 'function' ? update(hooks[i]) : update }]
  }
  const useRef = current => hooks[index++] ??= { current }
  const useLayoutEffect = (effect, deps) => {
    const i = index++
    if (!hooks[i] || deps.some((value, j) => value !== hooks[i][j])) { hooks[i] = deps; effect() }
  }
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes)
    : tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : []
  const client = createClient(() => ({ createElement: h, useState, useRef, useLayoutEffect, useEffect() {}, useId: () => 'workbench-sim' }))
  const browser = {
    effect(setup) { setup() }, inject(_needs, callback) { callback(this) }, get() { assert.fail('restoring the workbench must not navigate') },
    remote: { $mount: () => () => {}, superAgent: { openRouter() { assert.fail('render must not provision a Router') } } },
    locale: { register: () => () => {}, bind: () => key => en[key] },
    slots: { inject(_slot, setup) { setup() }, register(value, view) { slots.push({ value, view }) } },
  }
  await client.apply(browser)
  const setup = slots.find(entry => entry.value.name === 'main').view
  function render() {
    index = 0
    const component = setup({})
    return component.type(component.props)
  }
  hooks = []
  const initial = render()
  const tablist = nodes(initial).find(node => node.props.role === 'tablist')
  const heading = nodes(initial).find(node => node.type === 'header' && node.props.className === 'sa-page-head')
  const navigationComponent = heading.children[1]
  assert.equal(typeof navigationComponent.type, 'function')
  assert.equal(navigationComponent.type.name, 'NativeChat')
  const tabs = nodes(tablist).filter(node => node.props.role === 'tab')
  assert.equal(tabs.length, 3)
  assert.deepEqual(tabs.map(node => node.props['data-view']), ['board', 'list', 'execution'])
  assert(!nodes(tablist).includes(navigationComponent))
  tabs[2].props.onClick()
  render()
  hooks = [] // main slot unmounts for the native Conversation, then mounts on return
  const restored = nodes(render()).filter(node => node.props.role === 'tab')
  assert.deepEqual(restored.map(node => node.props['aria-selected']), [false, false, true])
})

test('overview buckets are disjoint and the same filters select ticket IDs', () => {
  const items = [row('one', 'needs-review'), row('two', 'waiting'), row('three', 'blocked'), row('four', 'stopping'), row('five', 'running'), row('six', 'queued'), row('seven', 'completed'), row('eight', 'stopped')]
  assert.deepEqual(items.map(groupFor), ['attention', 'attention', 'attention', 'active', 'active', 'active', 'ended', 'ended'])
  assert.deepEqual(filterTickets(items, { group: 'attention' }).map(x => x.id).sort(), ['one', 'three', 'two'])
  assert.deepEqual(filterTickets(items, { search: ' SEVEN ' }).map(x => x.id), ['seven'])
  assert.deepEqual(filterTickets(items, { group: 'ended', search: 'monthly', workspace: 'missing' }), [])
})

test('board status groups show all matching tickets with consistent counts', () => {
  const rows = [...Array.from({ length: 8 }, (_, i) => row(`waiting-${i}`, 'waiting')), row('running', 'running'),
    row('uncertain', 'stopping', { executionUncertain: true }), row('closed', 'completed')]
  assert.deepEqual(ticketNavigation(rows, 'attention'), [
    { key: 'attention', count: 9 }, { key: 'active', count: 1 }, { key: 'ended', count: 1 }, { key: 'tickets', count: 11 },
  ])
  assert.equal(filterTickets(rows, { group: 'attention' }).length, 9)
  assert.deepEqual(filterTickets(rows, { group: 'active', search: 'running' }).map(row => row.id), ['running'])
  assert.equal(ticketNavigation([...rows, row('unknown', 'future-state')], 'tickets').at(-2).key, 'other')
  assert.equal(ticketNavigation(rows, 'other').at(-2).count, 0)
})

test('failures distinguish permission, stale versions and ambiguous outcomes', () => {
  assert.deepEqual(describeFailure({ code: 'domain/version-conflict' }), { key: 'versionConflict', code: 'domain/version-conflict', uncertain: false, refresh: true })
  assert.equal(describeFailure({ code: 'super-agent/browser-only' }).key, 'browserOnly')
  assert.equal(describeFailure({ code: 'remote-access/denied' }).key, 'permissionDenied')
  assert.equal(describeFailure({ code: 'gateway/definition-unavailable' }).uncertain, false)
  assert.equal(describeFailure({ code: 'gateway/cancelled' }).uncertain, true)
  assert.equal(describeFailure({ code: '__proto__' }).key, 'operationUnknown')
})

test('a removed row restores focus to an ordered fallback', () => {
  assert.deepEqual(returnTargets(['a', 'b', 'c', 'd'], 'b'), ['b', 'c', 'd', 'a'])
  assert.deepEqual(returnTargets(['a', 'b'], 'gone'), ['gone'])
})

test('detail presents report, flow and historical facts without changing a ticket', () => {
  const h = (type, props, ...children) => typeof type === 'function'
    ? type({ ...props, children }) : { type, props, children }
  const Button = props => h('button', props, ...props.children)
  const Canvas = createCanvas({ h, Icon: () => null, Status: () => null, stamp: () => null, useState: value => [value, () => {}], useId: () => 'canvas-test' })
  const Detail = createDetail({ createElement: h, useId: () => 'test', useRef: () => ({}), useLayoutEffect: () => {} }, {
    Canvas,
    Button, Notice: props => h('div', { 'data-error': props.failure?.key }, ...props.children),
    Field: props => h('label', null, props.label, ...props.children), Status: () => null, stamp: () => null,
  })
  const walk = tree => tree && typeof tree === 'object'
    ? Array.isArray(tree) ? tree.flatMap(walk) : [tree, ...tree.children.flatMap(walk)] : [tree]
  const ticket = row('t', 'needs-review', { version: 6, candidate: { revision: 6, report: 'long report' }, acceptance: 'Acceptance evidence', inputs: [{ id: 'i', text: 'input receipt', state: 'responded' }] })
  const base = { t: (key, value) => value ? `${key}:${value.revision}` : key, ticket, setDetailView() {} }
  const ready = walk(Detail(base))
  assert(ready.includes('long report'))
  assert(ready.includes('Acceptance evidence'))
  assert.equal(ready.filter(node => node?.type === 'button').length, 3)
  assert(!ready.some(node => ['form', 'input', 'textarea'].includes(node?.type)))
  assert(ready.includes('responded'))
  const graph = walk(Detail({ ...base, detailView: 'canvas', setDetailView() {} }))
  assert(!graph.includes('long report'))
  assert(graph.some(node => node?.type === 'li' && node.props['aria-current'] === 'step' && node.props['data-node'] === 'review'))
  const accepted = walk(Detail({ ...base, ticket: { ...ticket, status: 'completed', reviews: [{ candidateRevision: 6, decision: 'approved', note: 'Reviewed all 3 facts', decidedAt: '2026-11-30T05:00:00Z' }] } }))
  assert(accepted.includes('reviewHistory'))
  assert(accepted.includes('Reviewed all 3 facts'))
})

test('canvas projects every current state without inventing completion or motion on stale data', () => {
  const expected = { queued: 'worker', running: 'worker', waiting: 'answer', 'needs-review': 'review', completed: 'closed', stopping: 'recovery', stopped: 'recovery', blocked: 'recovery' }
  for (const [status, current] of Object.entries(expected)) {
    const view = projectFlow(row('t', status))
    assert.equal(view.current, current)
    assert.equal(view.nodes.filter(node => node.current).length, 1)
    assert.equal(view.moving, status === 'running')
    assert.equal(view.nodes.find(node => node.key === 'closed').tone, status === 'completed' ? 'done' : 'idle')
    for (const { title, label } of view.nodes) assert(en[title] && en[label] && zh[title] && zh[label])
  }
  assert.equal(projectFlow(row('t', 'running'), false).moving, false)
  assert.equal(projectFlow(row('t', 'blocked', { executionUncertain: true })).status, 'flowUnknown')
  assert.equal(projectFlow(row('t', 'stopping', { executionUncertain: true })).status, 'stoppingUnknown')
  assert.equal(projectFlow(row('t', 'stopped')).nodes.find(node => node.key === 'worker').label, 'flowNoResult')
  assert.equal(projectFlow(row('t', '__proto__')).status, 'unknownStatus')
  assert.match(canvasStyles, /prefers-reduced-motion: no-preference/)
  assert.match(canvasStyles, /prefers-reduced-motion: reduce/)
  assert.match(canvasStyles, /sa-flow-motion:is\(\[data-moving\],:focus\)/)
})

test('browser contribution exposes board/activity reads and routing handoffs, not ticket writes or prompts', () => {
  const methods = contribution.spec.methods
  assert.deepEqual(Object.keys(methods).sort(), ['superAgent/activity', 'superAgent/list', 'superAgent/openRouter', 'superAgent/replyTarget'])
  for (const name of ['activity', 'list', 'openRouter']) assert.deepEqual(methods[`superAgent/${name}`].parameters, [])
  assert.equal(methods['superAgent/replyTarget'].parameters.length, 1)
  const [parameter] = methods['superAgent/replyTarget'].parameters
  assert.equal(parameter.source, 'json')
  assert(parameter.codec.create().safeParse({ ticketId: 'sa-example' }).success)
  assert(!parameter.codec.create().safeParse({ ticketId: 'sa-example', answer: 'must not send' }).success)
})

test('factory only requires React and owns real contribution, dictionaries and paired native slots', async () => {
  const uses = [], slots = [], disposers = [], registrations = []
  const client = createClient(name => { uses.push(name); return {} })
  assert.deepEqual(uses, ['react'])
  assert.deepEqual(client.inject, ['slots', 'locale', 'remote'])
  let disposed = false
  await client.apply({
    effect(setup) { disposers.push(setup()) },
    inject(deps, setup) {
      assert.deepEqual(deps, ['remote.superAgent', 'remote', 'slots'])
      setup(this)
    },
    locale: {
      register(ns, dictionaries) { registrations.push({ ns, dictionaries }); return () => {} },
      bind: () => key => en[key],
    },
    slots: { inject(_name, setup) { setup() }, register(value, view) { slots.push({ value, view }) } },
    remote: { async $mount(value) { assert.equal(value, contribution); return () => { disposed = true } } },
  })
  assert.equal(slots[0].value.name, 'sidebar.panellist')
  assert.equal(slots[1].value.name, 'main')
  assert.equal(slots[0].value.id, slots[1].value.key)
  assert.equal(slots[0].value.label(), 'SuperAgent')
  assert.equal(registrations[0].ns, slots[0].value.locale)
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  disposers.forEach(dispose => dispose())
  assert(disposed)
})
