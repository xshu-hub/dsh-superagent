import assert from 'node:assert/strict'
import test from 'node:test'
import { createCanvas } from '../../src/client/canvas.js'

function renderCanvas(instance = 'a') {
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
  let paused = false
  const Canvas = createCanvas({
    h, Icon: () => null, stamp: () => null,
    useId: () => `:${instance}:`,
    useState: () => [paused, update => { paused = update(paused) }],
  })
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes)
    : value && typeof value === 'object' ? [value, ...nodes(value.children)] : []
  return ({ fresh = true, ...ticket } = {}) => nodes(Canvas({
    id: `${instance}-panel`, fresh, t: (key, args) => args?.node ? `${key}: ${args.node} · ${args.state}` : key,
    ticket: { status: 'running', epoch: 2, ...ticket },
  }))
}

const liveParts = list => list.filter(node => node.props['data-live'])
const playback = list => list.find(node => node.type === 'button' && node.props['aria-controls'])
const controlled = list => list.find(node => node.props.id === playback(list).props['aria-controls'])
const summary = list => list.find(node => node.props.role === 'status').children[0]
const current = list => list.filter(node => node.props['aria-current'] === 'step')

test('the map exposes the genuine current step independently of decorative motion', () => {
  const view = renderCanvas()()
  assert.equal(view.find(node => node.type === 'ol').props['aria-label'], 'flowNodes')
  assert.equal(view.find(node => node.type === 'svg' && node.props.viewBox.startsWith('0 0 1000')).props['aria-hidden'], true)
  assert.deepEqual(liveParts(view).map(node => node.props['data-edge'] ?? node.props['data-node']), ['worker', 'worker'])
  assert.deepEqual(current(view).map(node => node.props['data-node']), ['worker'])
  assert.equal(summary(view), 'flowCurrent: flowWorker · running')
  assert.notEqual(controlled(view).props.id, controlled(renderCanvas('b')()).props.id)
})

test('the local pause control marks the whole graphic without changing ticket state', () => {
  const render = renderCanvas()
  const running = render()
  const button = playback(running)
  assert.ok(button.children.includes('pauseMotion'))
  assert.equal(controlled(running).props['data-paused'], undefined)
  button.props.onClick()

  const paused = render()
  assert.equal(controlled(paused).props['data-paused'], true)
  assert.ok(playback(paused).children.includes('resumeMotion'))
  assert.equal(liveParts(paused).length, 2)
  assert.equal(summary(paused), summary(running))
  assert.deepEqual(current(paused).map(node => node.props['data-node']), ['worker'])

  playback(paused).props.onClick()
  assert.equal(controlled(render()).props['data-paused'], undefined)
})

test('stale, uncertain, alternate and terminal views remain honest and static', () => {
  const render = renderCanvas()
  for (const [ticket, step, text] of [
    [{ fresh: false }, 'worker', 'flowStale: flowWorker · running'],
    [{ executionUncertain: true }, 'worker', 'flowCurrent: flowWorker · flowUnknown'],
    [{ status: 'waiting' }, 'answer', 'flowCurrent: flowAnswer · waiting'],
    [{ status: 'stopped' }, 'recovery', 'flowCurrent: flowRecovery · stopped'],
    [{ status: 'completed' }, 'closed', 'flowCurrent: flowClosed · completed'],
  ]) {
    const view = render(ticket)
    assert.deepEqual(liveParts(view), [])
    const stopped = playback(view)
    assert.equal(stopped.props['aria-disabled'], true)
    assert.ok(stopped.children.includes('motionInactive'))
    stopped.props.onClick()
    assert.equal(controlled(render(ticket)).props['data-paused'], undefined)
    assert.deepEqual(current(view).map(node => node.props['data-node']), [step])
    assert.equal(summary(view), text)
  }
  assert.ok(playback(render()).children.includes('pauseMotion'))
})
