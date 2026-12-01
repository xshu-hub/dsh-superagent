import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeChat, createNativeNavigation, getNativeTarget } from '../../src/client/native-chat.js'

const ok = value => ({ ok: true, value })
const no = code => ({ ok: false, error: { code } })
const question = { id: 'question-first', revision: 17 }
const reply = { sessionId: 'old-native-router', command: 'SA-ANSWER sa-ticket question-first 17 -- ' }
const canonical = { sessionId: 'canonical-router', workspaces: [{ id: 'w-a', label: 'Alpha' }, { id: 'w-b', label: 'Beta' }] }

const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
const treeNodes = node => Array.isArray(node) ? node.flatMap(treeNodes)
  : node && typeof node === 'object' ? [node, ...node.children.flatMap(treeNodes)] : []

// Model only the hook values and callbacks this component owns; no DSH profile or message transport.
function mount({ remote, navigation, ...props }) {
  let next = 0
  const slots = []
  const cleanups = []
  const state = (initial) => {
    const i = next++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const Component = createNativeChat({ h, Button: 'TestButton', Notice: 'TestNotice', useId: () => 'test', useState: state,
    useRef(initial) {
      const i = next++
      return slots[i] ??= { current: initial }
    },
    useLayoutEffect(effect, deps) {
      const i = next++
      if (slots[i]?.some((value, j) => value !== deps[j]) ?? !(i in slots)) {
        slots[i] = deps
        cleanups[i]?.()
        cleanups[i] = effect()
      }
    },
  })
  function view() {
    next = 0
    return treeNodes(Component({ t: key => key, getRemote: () => remote, navigation, ...props }))
  }
  return {
    view, unmount: () => cleanups.forEach(cleanup => cleanup?.()),
    button: label => view().find(node => node.type === 'TestButton' && node.children[0] === label),
    helper: key => view().find(node => node.type === 'TestNotice' && node.props.failure?.key === key),
    field: type => view().find(node => node.type === type),
  }
}

test('native handoff lookup accepts only a command for the displayed question and preserves exact separators', async () => {
  const requests = []
  const remote = {
    openRouter(...args) { requests.push(['openRouter', args]); return ok(canonical) },
    replyTarget(...args) { requests.push(['replyTarget', args]); return ok(reply) },
  }
  assert.deepEqual(await getNativeTarget(() => remote), { value: canonical })
  assert.deepEqual(await getNativeTarget(() => remote, 'sa-ticket', question), { value: reply })
  assert.deepEqual(requests, [['openRouter', []], ['replyTarget', [{ ticketId: 'sa-ticket' }]]])
  const changed = await getNativeTarget(() => remote, 'sa-ticket', { ...question, revision: 18 })
  assert.equal(changed.failure.key, 'replyTargetChanged')
  for (const command of [reply.command.trimEnd(), `${reply.command}\n`, reply.command.replace('sa-ticket', 'different-ticket'), `${reply.command}unexpected answer`]) {
    assert.equal((await getNativeTarget(() => ({ replyTarget: () => ok({ ...reply, command }) }), 'sa-ticket', question)).failure.key, 'replyTargetUnavailable')
  }
  assert.equal((await getNativeTarget(() => ({ replyTarget: () => no('super-agent/router-reply-unavailable') }), 'sa-ticket', question)).failure.key, 'replyNoLongerWaiting')
  assert.equal((await getNativeTarget(() => ({ openRouter: () => no('super-agent/router-archived') }))).failure.key, 'routerChatArchived')
  assert.equal((await getNativeTarget(() => ({ openRouter: () => no('remote-access/denied') }))).failure.key, 'permissionDenied')
  assert.equal((await getNativeTarget(() => ({}))).failure.key, 'routerChatUnavailable')
})

test('native adapter borrows the exact retained binding, seeds only empty drafts, and never sends', () => {
  const calls = []
  const binding = { sessionId: reply.sessionId, ctx: {} }
  const forbid = () => assert.fail('new messages must be sent only by the human in the native composer')
  let outcome = 'applied'
  const services = {
    uiWorkspace: { openSession(id) { calls.push(['open', id]) }, startSession: forbid },
    sessions: { binding(id) { calls.push(['binding', id]); return binding }, create: forbid },
    conversation: { send: forbid, input: {
      requestDraftInitialization(target, options) {
        assert.equal(target, binding)
        calls.push(['draft', options])
        return outcome
      },
      for(scope) {
        assert.equal(scope, binding.ctx)
        return { notify(level, message) { calls.push(['notice', level, message]) }, submit: forbid }
      },
    } },
  }
  const navigation = createNativeNavigation(name => services[name])
  assert.equal(navigation.open(reply.sessionId, reply.command, 'Manual prefix'), 'applied')
  assert.deepEqual(calls, [['open', reply.sessionId], ['binding', reply.sessionId],
    ['draft', { prompt: reply.command, whenDraftExists: 'keep' }]])
  for (outcome of ['preserved', 'blocked']) {
    calls.length = 0
    assert.equal(navigation.open(reply.sessionId, reply.command, 'Manual prefix'), 'manual')
    assert.deepEqual(calls.at(-1), ['notice', 'info', 'Manual prefix'])
  }
  calls.length = 0
  delete services.conversation.input.requestDraftInitialization
  assert.equal(navigation.open(reply.sessionId, reply.command, 'Manual prefix'), 'manual')
  assert.deepEqual(calls, [['open', reply.sessionId], ['binding', reply.sessionId], ['notice', 'info', 'Manual prefix']])
  calls.length = 0
  assert.equal(navigation.open('canonical-router'), 'empty')
  assert.deepEqual(calls, [['open', 'canonical-router']])
  assert.throws(() => createNativeNavigation(() => undefined).open('canonical-router'), /navigation is unavailable/)
})

test('report handoff provisions only on explicit heading action, then opens only the chosen native draft', async () => {
  const calls = []
  const ui = mount({ remote: { openRouter(...args) { calls.push(['lookup', ...args]); return ok(canonical) } },
    navigation: { open(...args) { calls.push(['open', ...args]) } },
  })
  assert.deepEqual(calls, [])
  const trigger = ui.button('routerChat')
  assert.equal(trigger.props['aria-expanded'], false)
  await trigger.props.onClick()
  assert.deepEqual(calls, [['lookup']])
  assert.equal(ui.field('select').props.value, '')
  assert(ui.button('openRouterChatOnly'))
  assert(!ui.field('input'))
  ui.field('select').props.onChange({ target: { value: 'w-b' } })
  const field = ui.field('input')
  assert.equal(field.props.value, 'SA-REPORT w-b -- ')
  assert.equal(field.props.readOnly, true)
  assert(ui.button('copyChatPrefix'))
  await ui.button('openRouterChat').props.onClick()
  assert.deepEqual(calls, [['lookup'], ['open', 'canonical-router', 'SA-REPORT w-b -- ', 'routerChatManual']])
  assert.equal(ui.button('routerChat').props['aria-expanded'], false)
  assert(!ui.field('form'))
})

test('the manual copy path preserves the final separator and falls back to text selection', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else delete globalThis.navigator })
  const ui = mount({ remote: { openRouter: () => ok({ ...canonical, workspaces: [canonical.workspaces[0]] }) },
    navigation: { open() { assert.fail('Copy must not navigate or send') } },
  })
  const actions = []
  const text = 'SA-REPORT w-a -- '
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: value => actions.push(value) } } })
  await ui.button('routerChat').props.onClick()
  assert.equal(ui.field('input').props.value, text)
  await ui.button('copyChatPrefix').props.onClick()
  assert.deepEqual(actions, [text])
  assert(ui.view().some(node => node.props.role === 'status' && node.children.includes('chatPrefixCopied')))
  globalThis.navigator.clipboard.writeText = () => { throw new Error('clipboard unavailable') }
  ui.field('input').props.ref.current = { focus() { actions.push('focus') }, select() { actions.push('select') } }
  await ui.button('copyChatPrefix').props.onClick()
  assert.deepEqual(actions, [text, 'focus', 'select'])
  assert(ui.view().some(node => node.props.role === 'status' && node.children.includes('chatPrefixCopyFailed')))
})

test('reply handoff rechecks on navigation, rejects stale resolution, and opens the exact older Router when unchanged', async () => {
  let current = reply
  const calls = []
  const ui = mount({ ticketId: 'sa-ticket', question, remote: { replyTarget(args) { calls.push(['read', args]); return ok(current) } },
    navigation: { begin: () => new AbortController().signal, open(...args) { calls.push(['open', ...args]) } },
  })
  await ui.button('replyChat').props.onClick()
  assert.equal(ui.field('input').props.value, reply.command)
  current = { ...reply, command: 'SA-ANSWER sa-ticket question-new 18 -- ' }
  await ui.button('openReplyChat').props.onClick()
  assert(ui.helper('replyTargetChanged'))
  assert.equal(ui.field('input'), undefined)
  assert(calls.every(([type]) => type === 'read'))
  current = reply
  await ui.button('retryChatLookup').props.onClick()
  await ui.button('openReplyChat').props.onClick()
  assert.deepEqual(calls.slice(0, -1), Array.from({ length: 4 }, () => ['read', { ticketId: 'sa-ticket' }]))
  assert.deepEqual(calls.at(-1), ['open', reply.sessionId, reply.command, 'replyChatManual'])
})

test('a freshly provisioned Router refreshes only the Client catalog before opening', async () => {
  let resolve
  const calls = []
  const byId = {}
  const native = {
    sessions: {
      list: { getSnapshot: () => ({ byId }) },
      binding: () => undefined,
      refresh() { calls.push('refresh'); return new Promise(done => { resolve = done }) },
    },
    uiWorkspace: { openSession(id) { assert(byId[id]); calls.push(id) } },
  }
  const navigation = createNativeNavigation(name => native[name])
  const ui = mount({ remote: { openRouter: () => ok({ sessionId: canonical.sessionId, workspaces: [] }) }, navigation })
  await ui.button('routerChat').props.onClick()
  assert.deepEqual(calls, [])
  const pending = ui.button('openRouterChat').props.onClick()
  assert(ui.button('routerChatOpening'))
  assert.deepEqual(calls, ['refresh'])
  byId[canonical.sessionId] = { id: canonical.sessionId }
  resolve()
  await pending
  assert.deepEqual(calls, ['refresh', canonical.sessionId])
  assert.equal(navigation.prepare(canonical.sessionId), undefined)
})

test('closing or superseding a pending reply cannot steal native navigation', async () => {
  let resolve
  const controller = new AbortController()
  let delay = false
  const ui = mount({ ticketId: 'sa-ticket', question, remote: { replyTarget() { return delay ? new Promise(done => { resolve = done }) : ok(reply) } },
    navigation: { begin: () => controller.signal, open() { assert.fail('late request must not navigate') } },
  })
  await ui.button('replyChat').props.onClick()
  delay = true
  const pending = ui.button('openReplyChat').props.onClick()
  assert.equal(ui.button('replyTargetLoading').props['aria-busy'], true)
  controller.abort()
  resolve(ok(reply))
  await pending
  assert(ui.button('openReplyChat'))
  const abandoned = ui.button('openReplyChat').props.onClick()
  ui.unmount()
  resolve(ok(reply))
  await abandoned
})
