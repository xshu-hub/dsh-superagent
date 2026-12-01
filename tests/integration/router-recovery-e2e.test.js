import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ROUTER_PRESET, ROUTER_TOOL } from '../../src/router/index.js'
import { WORKER_PRESET } from '../../src/worker/index.js'
import { answerText, install, objective, questionText, recoveryFixture, reportText } from './router-recovery-e2e-fixture.js'

const notices = (events, kind) => events.filter(event => event.type === 'user/message' && event.surfaceOp === 'append'
  && event.data.source?.kind === 'dsh-superagent-notice' && event.data.source.noticeKind === kind)
const rpcMessageIds = (events, requestId) => new Set(events.flatMap(event => event.type === 'agent/inbox/spliced'
  ? event.data.inserted : event.type === 'user/message' ? [event.data] : [])
  .filter(message => message.source?.rpcId === requestId).map(message => message.id))
const noticeToPoint = { 'question-notified': 'question', 'reply-confirmed': 'answer-queued', 'report-notified': 'report-ready' }

async function until(read, label) {
  const end = Date.now() + 8_000
  do {
    const value = await read()
    if (value) return value
    await delay(20)
  } while (Date.now() < end)
  assert.fail(`Timed out waiting for ${label}`)
}

async function oneTicket(host, status) {
  const [ticket, extra] = await host.read('list')
  assert.equal(extra, undefined, 'a reply never creates a second ticket')
  if (ticket?.status === 'blocked') assert.fail(ticket.error)
  return ticket?.status === status ? ticket : undefined
}

async function assertStrictReads(host) {
  const apiOwner = host.ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  for (const method of ['list', 'activity', 'openRouter']) {
    assert(host.ctx.typert.local.get(`superAgent/${method}`), `${method} has a real Typert descriptor`)
    await assert.rejects(host.read(method, {}, apiOwner), { code: 'super-agent/browser-only' })
    await assert.rejects(host.read(method, { unexpected: true }), { code: 'gateway/arguments-invalid' })
  }
  await assert.rejects(host.read('replyTarget', { request: { ticketId: 'missing-ticket' } }, apiOwner), { code: 'super-agent/browser-only' })
  await assert.rejects(host.read('replyTarget', { request: { ticketId: 'missing-ticket', unexpected: true } }), { code: 'gateway/input-invalid' })
  for (const method of ['create', 'input', 'answer', 'review', 'stop', 'retry', 'workspaces']) {
    assert.equal(host.ctx.typert.local.get(`superAgent/${method}`), undefined)
    await assert.rejects(host.read(method, { request: {} }), { code: 'gateway/invocation-unavailable' })
  }
}

function assertNativeActivity(view, ticket, journals, expected) {
  const stream = view.streams.find(item => item.ticketId === ticket.id)
  assert(stream, 'linked activity has native evidence')
  assert.deepEqual(stream.roles, { router: 'idle', worker: 'idle' })
  assert.equal(stream.id, ticket.id)
  assert.equal(new Set(stream.events.map(point => point.id)).size, stream.events.length)
  assert.deepEqual(stream.events.map(point => `${point.role}/${point.kind}`).sort(), expected.sort())
  // Do not trust the board's state as evidence: every projected point must
  // refer to an event from the journal of the exact bound native Session.
  for (const point of stream.events) {
    const [sessionId, events] = journals[point.role]
    const digest = createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
    const [identity, seq] = point.id.split(':')
    assert.equal(identity, digest)
    const event = events.find(event => event.seq === Number(seq))
    assert(event, `no durable event for ${point.role}/${point.kind} at sequence ${seq}`)
    assert.equal(point.at, new Date(event.time).toISOString())
    if (point.kind === 'dispatch-requested') {
      assert.equal(event.type, 'tool/call')
      assert.equal(event.data.name, ROUTER_TOOL)
    } else if (point.kind === 'dispatch-confirmed') {
      assert.equal(event.type, 'tool/result')
      assert.deepEqual(JSON.parse(event.data.message.content[0].text), { ticketId: ticket.id, status: 'queued' })
    } else if (point.kind.startsWith('turn-')) {
      assert.equal(event.type, point.kind === 'turn-started' ? 'turn/start' : 'turn/end')
      if (event.type === 'turn/end') assert.equal(event.data.reason.kind, 'completed')
    } else {
      assert.equal(event.type, 'user/message')
      assert.equal(event.data.source.kind, 'dsh-superagent-notice')
      assert.equal(event.data.source.noticeKind, noticeToPoint[point.kind])
      assert.equal(event.data.source.ticketId, ticket.id)
    }
  }
  return stream
}

const initialPoints = () => ['router/turn-started', 'router/turn-completed', 'router/dispatch-requested', 'router/dispatch-confirmed',
  'router/question-notified', 'worker/turn-started', 'worker/turn-completed']

function readDatabase(path, read) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return read(db) } finally { db.close() }
}
const unresolvedNotices = path => readDatabase(path, db => db.prepare('SELECT id FROM router_notice ORDER BY seq').all().map(row => row.id))
const residentIdentity = path => readDatabase(path, db => ({
  ...db.prepare('SELECT session_id AS sessionId, created_at AS createdAt FROM router_resident WHERE slot=1').get(),
}))

test('installed DSH restarts after a Router question, recovers the same Worker, and reads only native evidence', { skip: !install && 'DSH_INSTALL_DIR is missing', timeout: 45_000 }, async t => {
  const fixture = await recoveryFixture(t)
  let host = await fixture.start()
  const workspace = await host.ctx.workspaceRegistry.create(fixture.cwd, 'Restart fixture')
  await assertStrictReads(host)
  assert.deepEqual(host.ctx.sessions.list(), [], 'unauthorized opens did not create a Session')
  const [firstOpen, secondOpen, thirdOpen] = await Promise.all(Array.from({ length: 3 }, () => host.read('openRouter')))
  const { sessionId: routerId } = firstOpen
  assert.deepEqual([secondOpen, thirdOpen], [firstOpen, firstOpen], 'concurrent opens share the canonical identity')
  assert.deepEqual(firstOpen.workspaces, [{ id: workspace.id, label: 'Restart fixture' }])
  assert.deepEqual(host.ctx.sessions.list().map(session => session.id), [routerId])
  const routerStamp = host.ctx.sessions.get(routerId).header.createdAt
  assert.deepEqual(residentIdentity(fixture.databasePath), { sessionId: routerId, createdAt: routerStamp })
  assert.deepEqual(host.providerCalls, [], 'opening the resident Router does not call a model')
  // The installed persistence listener still writes; a separate DSH flush
  // listener reports a lost acknowledgement so the committed outbox survives.
  host.ctx.on('session/flush', session => {
    if (session.id === routerId && notices(session.snapshotEvents(), 'question').length) {
      throw new Error('fixture lost the question flush acknowledgement before restart')
    }
  })
  const originalRouter = await host.prompt(routerId, 'dispatch-before-restart', `SA-REPORT ${workspace.id} -- ${objective}`)
  const dispatchEnd = originalRouter.session.snapshotEvents().find(event => event.type === 'turn/end')
  assert.equal(dispatchEnd?.data.reason.kind, 'completed', dispatchEnd?.data.reason.error?.message)
  const waiting = await until(() => oneTicket(host, 'waiting'), 'a durable question')
  const workerId = waiting.workerSessionId
  const question = await until(async () => notices(await host.events(routerId), 'question')[0], 'the question in native storage')
  const originalWorker = host.ctx.agents.get(workerId)
  assert.equal(originalRouter.session.header.agentPreset, ROUTER_PRESET)
  assert.equal(originalRouter.session.header.cwd, fixture.routerAnchor)
  assert.notEqual(originalRouter.session.header.cwd, fixture.cwd)
  assert.equal(waiting.workspaceId, workspace.id)
  assert.equal(waiting.objective, objective)
  assert.equal(originalWorker.session.header.agentPreset, WORKER_PRESET)
  assert.equal(originalWorker.session.header.cwd, fixture.cwd)
  assert.equal(waiting.question.text, questionText)
  assert.equal(question.data.source.ticketId, waiting.id)
  assert.equal(question.data.source.questionId, waiting.question.id)
  assert.equal(question.data.source.revision, waiting.question.revision)
  const answerPrefix = `SA-ANSWER ${waiting.id} ${waiting.question.id} ${waiting.question.revision} -- `
  assert(question.data.content[0].text.includes(answerPrefix))
  assert(question.data.content[0].text.includes(questionText))
  assert.deepEqual(unresolvedNotices(fixture.databasePath), [question.data.id])
  assert.deepEqual(host.providerCalls.map(call => call.role), ['dispatch', 'worker'])
  assert(!host.providerCalls[0].messages.includes(`SA-REPORT ${workspace.id}`), 'Router model receives the objective, not the command binding')
  assert.deepEqual(host.providerCalls[0].tools, [ROUTER_TOOL])
  assert.deepEqual(host.providerCalls.find(call => call.role === 'worker').tools, [])
  for (const field of ['workspacePath', 'routerOrigin', 'routerSessionId', 'workerSessionCreated']) assert(!Object.hasOwn(waiting, field))

  // Dispose the entire Host, including SQLite, Loader and agents. Reopen only
  // the persisted fixture profile in an otherwise empty native Host.
  host = await fixture.start()
  const unconfirmed = () => unresolvedNotices(fixture.databasePath)
  // No RPC or prompt has opened the Router in this Host. The durable outbox
  // resumes its exact canonical destination and confirms the existing append.
  await until(() => unconfirmed().length === 0, 'outbox acknowledgement after automatic Router restore')
  const restoredRouter = host.ctx.agents.get(routerId)
  assert(restoredRouter && restoredRouter !== originalRouter)
  assert.equal(restoredRouter.session.header.createdAt, routerStamp)
  assert.equal(restoredRouter.session.header.cwd, fixture.routerAnchor)
  assert.equal(host.ctx.agentPresets.composedPreset(restoredRouter.ctx), ROUTER_PRESET)
  assert.equal(host.ctx.agents.get(workerId), undefined)
  assert.deepEqual(host.ctx.workspaceRegistry.get(workspace.id).sessionIds, [workerId])
  assert.deepEqual(await oneTicket(host, 'waiting'), waiting)
  assert.deepEqual(await host.read('openRouter'), firstOpen)
  const replyTarget = { request: { ticketId: waiting.id } }
  assert.deepEqual(await host.read('replyTarget', replyTarget), { sessionId: routerId, command: answerPrefix })
  assert.equal(host.ctx.agents.get(routerId), restoredRouter)
  const coldRouter = await host.events(routerId)
  const coldWorker = await host.events(workerId)
  assert.deepEqual(notices(coldRouter, 'question'), [question], 'the same native question survived restart exactly once')
  assertNativeActivity(await host.read('activity'), waiting, { router: [routerId, coldRouter], worker: [workerId, coldWorker] }, initialPoints())
  assert.equal(host.ctx.sessions.get(workerId), undefined, 'history reads did not attach Worker')
  assert.deepEqual(host.providerCalls, [], 'restore/read/notice delivery do not call a model')

  const { sessionId: other } = await host.create({ workspaceId: workspace.id, agentPreset: ROUTER_PRESET })
  const answer = `${answerPrefix}${answerText}`
  await host.prompt(other, 'cross-conversation-reply', answer)
  assert.equal(host.ctx.agents.get(routerId), restoredRouter)
  const stale = `SA-ANSWER ${waiting.id} ${waiting.question.id} ${waiting.question.revision - 1} -- ${answerText}`
  assert.equal(await host.prompt(routerId, 'stale-after-restart', stale), restoredRouter)
  assert.equal(host.ctx.agents.get(workerId), undefined, 'neither invalid reply restored the Worker')
  assert.deepEqual(await oneTicket(host, 'waiting'), waiting)
  assert.equal(notices(await host.events(other), 'answer-rejected').length, 0, 'no passive message before a protected system head')
  const invalidReplyJournal = await host.events(routerId)
  assert.equal(notices(invalidReplyJournal, 'answer-rejected').length, 1)
  assert.deepEqual(notices(invalidReplyJournal, 'question'), [question], 'a recovered acknowledgement does not append a second question')
  assert.deepEqual(host.providerCalls, [], 'notice recovery and invalid replies bypass inference')

  await host.prompt(routerId, 'exact-owner-answer', answer)
  await host.prompt(routerId, 'exact-owner-answer', answer) // same native request ID, hosted replay
  const report = await until(() => oneTicket(host, 'needs-review'), 'report from the restored Worker')
  await until(async () => notices(await host.events(routerId), 'report-ready')[0], 'durable report-ready notice')
  await until(() => unconfirmed().length === 0, 'report-ready acknowledgement before second restart')
  assert.equal(report.id, waiting.id)
  assert.equal(report.workerSessionId, workerId)
  assert.equal(report.assignmentId, waiting.assignmentId)
  assert.equal(report.epoch, waiting.epoch)
  assert.equal(report.question, undefined)
  assert.equal(report.reviews, undefined, 'notification is not approval')
  await assert.rejects(host.read('replyTarget', replyTarget), { code: 'super-agent/router-reply-unavailable' })
  assert.equal(report.candidate.report, reportText)
  assert.deepEqual(report.inputs.map(({ text, state }) => ({ text, state })), [{ text: answerText, state: 'responded' }])
  const resumedWorker = host.ctx.agents.get(workerId)
  assert(resumedWorker && resumedWorker !== originalWorker)
  assert.equal(resumedWorker.session.header.createdAt, originalWorker.session.header.createdAt)
  assert.deepEqual(host.providerCalls.map(({ role, tools }) => ({ role, tools })), [{ role: 'worker', tools: [] }])
  assert(host.providerCalls[0].messages.includes(questionText), 'the resumed Worker received its previous model turn')
  assert(host.providerCalls[0].messages.includes(answerText), 'the exact answer reached the resumed Worker')

  // Cold replay must deduplicate too. A different request ID replaying the
  // now-closed question is a rejected command, not another Worker input.
  host = await fixture.start()
  assert.equal(host.ctx.agents.get(workerId), undefined)
  assert.equal(host.ctx.agents.get(routerId), undefined, 'no outstanding notice needs to restore the Router')
  assert.deepEqual(await oneTicket(host, 'needs-review'), report)
  await host.prompt(other, 'exact-owner-answer', answer) // same RPC ID cannot transfer the receipt to another Session
  assert.equal(host.ctx.agents.get(routerId), undefined)
  await host.prompt(routerId, 'exact-owner-answer', answer)
  await host.prompt(routerId, 'new-request-for-closed-question', answer)
  assert.deepEqual(await oneTicket(host, 'needs-review'), report)
  assert.equal(host.ctx.agents.get(workerId), undefined)
  assert.deepEqual(host.providerCalls, [], 'cold replay and closed-question rejection never call a model')
  const routerEvents = await host.events(routerId)
  const workerEvents = await host.events(workerId)
  const outsiderEvents = await host.events(other)
  assert.deepEqual(notices(routerEvents, 'question'), [question])
  const queued = notices(routerEvents, 'answer-queued')
  const ready = notices(routerEvents, 'report-ready')
  assert.equal(queued.length, 1)
  assert.equal(ready.length, 1)
  assert.equal(queued[0].data.source.ticketId, waiting.id)
  assert.equal(queued[0].data.source.questionId, waiting.question.id)
  assert.equal(queued[0].data.source.revision, waiting.question.revision)
  assert.equal(ready[0].data.source.ticketId, waiting.id)
  assert.equal(ready[0].data.source.revision, report.candidate.revision)
  assert.equal(notices(routerEvents, 'answer-rejected').length, 2)
  assert.equal(rpcMessageIds(routerEvents, 'exact-owner-answer').size, 1)
  assert.deepEqual(['question', 'answer-queued', 'report-ready'].flatMap(kind => notices(outsiderEvents, kind)), [])
  assert.equal(notices(outsiderEvents, 'answer-rejected').length, 0)
  assert.deepEqual(workerEvents.slice(0, coldWorker.length), coldWorker, 'Worker history was extended, not rewritten')

  const view = await host.read('activity')
  assertNativeActivity(view, report, { router: [routerId, routerEvents], worker: [workerId, workerEvents] },
    [...initialPoints(), 'router/reply-confirmed', 'router/report-notified', 'worker/turn-started', 'worker/turn-completed'])
  for (const privateValue of [routerId, workerId, objective, questionText, answerText, reportText, fixture.cwd]) {
    assert(!JSON.stringify(view).includes(privateValue), 'activity omits raw Session identities and private transcript content')
  }

  // Same SQLite ticket but no native journals available: the read projection
  // cannot infer either role's history or turn state from domain status.
  host = await fixture.start({ journals: 'unavailable-journals' })
  assert.deepEqual(await oneTicket(host, 'needs-review'), report)
  assert.equal(await host.ctx.sessionPersistence.stat(routerId), undefined)
  assert.equal(await host.ctx.sessionPersistence.stat(workerId), undefined)
  await assert.rejects(host.read('openRouter'), { code: 'super-agent/router-unavailable' })
  await assert.rejects(host.read('openRouter'), { code: 'super-agent/router-unavailable' })
  assert.equal(await host.ctx.sessionPersistence.stat(routerId), undefined, 'a sealed Router journal cannot be replaced')
  assert.deepEqual(residentIdentity(fixture.databasePath), { sessionId: routerId, createdAt: routerStamp })
  assert.deepEqual(host.ctx.sessions.list(), [], 'open did not create a substitute conversation')
  assert.deepEqual(await host.read('activity'), { streams: [], limited: false })
  assert.deepEqual(host.providerCalls, [])
})
