import assert from 'node:assert/strict'
import test from 'node:test'
import { createSnapshotHook } from '../../src/client/snapshots.js'

const turn = () => new Promise(resolve => setImmediate(resolve))
const success = value => ({ ok: true, value })
const failure = code => ({ ok: false, error: { code } })

// Exercise the polling state machine without starting a browser or changing the profile.
function mount(remote, { method = 'activity', optional = true } = {}) {
  let saved, cleanup, started
  const ref = { current: null }
  const useSnapshot = createSnapshotHook({
    useState(initial) {
      if (saved === undefined) saved = initial
      return [saved, next => { saved = typeof next === 'function' ? next(saved) : next }]
    },
    useRef: () => ref,
    useEffect(effect) { if (!started) { started = true; cleanup = effect() } },
  })
  const read = () => useSnapshot({ method, getRemote: () => remote, validate: Array.isArray, unavailable: `${method}Unavailable`, optional })
  read()
  return { read, close: () => cleanup() }
}

test('polling success, recoverable failure and access loss are independent of the board', async t => {
  const retained = ['stream']
  let result = success(retained)
  const activity = mount({ activity: () => result })
  const board = mount({ list: () => success(['ticket']) }, { method: 'list', optional: false })
  t.after(() => { activity.close(); board.close() })
  await turn()
  assert.equal(activity.read().verified, true)
  assert.deepEqual(board.read().value, ['ticket'])
  result = failure('gateway/cancelled')
  await activity.read().refresh()
  assert.equal(activity.read().verified, false)
  assert.equal(activity.read().failure.key, 'activityUnavailable')
  assert.equal(activity.read().value, retained)
  assert.equal(board.read().verified, true)
  result = success(['recovered'])
  await activity.read().refresh()
  assert.equal(activity.read().verified, true)
  assert.equal(activity.read().failure, null)
  result = failure('remote-access/denied')
  await activity.read().refresh()
  assert.equal(activity.read().failure.key, 'permissionDenied')
  assert.equal(activity.read().ready, false)
  assert.equal(activity.read().value, null)
})

test('a manually refreshed snapshot cannot be replaced by a hung poll arriving late', async t => {
  let release, calls = 0
  const activity = mount({ activity: () => ++calls === 1 ? new Promise(resolve => { release = resolve }) : success(['latest']) })
  t.after(activity.close)
  await turn()
  await activity.read().refresh()
  release(success(['outdated']))
  await turn()
  assert.deepEqual(activity.read().value, ['latest'])
})

test('an older Host with no activity method has an explicit unavailable state', async t => {
  const activity = mount({ list: () => success([]) })
  t.after(activity.close)
  await turn()
  assert.equal(activity.read().failure.key, 'activityUnavailable')
  assert.equal(activity.read().ready, false)
  assert.equal(activity.read().loading, false)
})

test('freshness expires when later polls hang without returning an error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let calls = 0
  const activity = mount({ activity: () => calls++ ? new Promise(() => {}) : success(['stream']) })
  t.after(activity.close)
  await turn()
  assert.equal(activity.read().verified, true)
  t.mock.timers.tick(15_000)
  await turn()
  assert.equal(activity.read().verified, false)
  assert.deepEqual(activity.read().value, ['stream'])
  assert.equal(activity.read().failure, null)
})
