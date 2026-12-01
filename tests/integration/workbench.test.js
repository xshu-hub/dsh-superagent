import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openDomain } from '../../src/domain/index.js'
import { createWorkbench, requireBrowser } from '../../src/host/workbench.js'

const first = { requestId: 'create-1', workspaceId: 'registration', title: 'Same title', objective: 'Write a short operational summary.', acceptance: 'One short paragraph.' }
const change = (ticket, key) => ({ requestId: key, ticketId: ticket.id, expectedVersion: ticket.version })

async function until(fn, predicate) {
  for (let i = 0; i < 100; i++) {
    const value = fn()
    if (predicate(value)) return value
    await delay(8)
  }
  assert.fail('Timed out waiting for workbench state')
}

async function setup(t, worker, { wrapDomain, ...options } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'sa-workbench-'))
  const path = join(root, '普通 folder')
  await mkdir(path)
  const registry = [{ id: 'registration', title: 'Example', path }]
  const domain = openDomain({ path: join(root, 'domain.sqlite') })
  const workbench = createWorkbench({
    domain: wrapDomain?.(domain) ?? domain,
    workspaceRegistry: { get: id => registry.find(ws => ws.id === id), list: () => registry },
    worker, ...options,
  })
  t.after(async () => {
    try { await workbench.close() } finally {
      try { domain.close() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  return { workbench, registry, domain }
}

const defaultWorker = {
  stop() {}, dispose() {},
  run({ ticket, effect, observedStarted }) {
    observedStarted()
    return { kind: 'report', report: `${ticket.title}: ${effect.text ?? 'initial report'}` }
  },
}

test('only the exact browser Peer may call the workbench; owner label alone is insufficient', () => {
  const controller = new AbortController()
  const peer = { principal: { kind: 'owner' }, signal: controller.signal }
  const connection = { browserPeer: peer }
  requireBrowser(connection, { peer })
  assert.throws(() => requireBrowser(connection, { peer: { ...peer } }), { code: 'super-agent/browser-only' })
  assert.throws(() => requireBrowser(connection, undefined), { code: 'super-agent/browser-only' })
  controller.abort()
  assert.throws(() => requireBrowser(connection, { peer }), { code: 'super-agent/browser-only' })
})

test('ordinary-directory order, same-title routing, targeted follow-up and exact review version', async t => {
  const { workbench, registry } = await setup(t, defaultWorker)
  assert.deepEqual(workbench.workspaces(), [{ id: 'registration', label: 'Example' }])
  const a = await workbench.create(first)
  const b = await workbench.create({ ...first, requestId: 'create-2' })
  registry[0].title = 'Renamed Example'
  assert.deepEqual(await workbench.create(first), a)
  await assert.rejects(() => workbench.create({ ...first, objective: 'Conflicting request' }), { code: 'domain/idempotency-conflict' })
  const row = id => () => workbench.list().find(ticket => ticket.id === id)
  const initial = await until(row(a.id), ticket => ticket?.status === 'needs-review')
  const other = await until(row(b.id), ticket => ticket?.status === 'needs-review')
  assert.equal(initial.workerSessionId, a.workerSessionId)
  assert.notEqual(a.workerSessionId, b.workerSessionId)
  assert.equal(Object.hasOwn(initial, 'workspacePath'), false)
  workbench.input({ ...change(initial, 'add'), text: 'Include the next step.' })
  const revised = await until(row(a.id), ticket => ticket?.status === 'needs-review' && ticket.candidate.revision > initial.candidate.revision)
  assert.equal(revised.inputs[0].state, 'responded')
  assert.equal(revised.workerSessionId, initial.workerSessionId)
  assert.equal(revised.candidate.report, 'Same title: Include the next step.')
  assert.deepEqual(row(b.id)(), other)
  assert.throws(() => workbench.review({ ...change(revised, 'obsolete'), candidateRevision: initial.candidate.revision, decision: 'approve' }), { code: 'domain/version-conflict' })
  const review = { ...change(revised, 'approve'), candidateRevision: revised.candidate.revision, decision: 'approve' }
  const accepted = workbench.review(review)
  assert.equal(accepted.status, 'completed')
  assert.deepEqual(workbench.review(review), accepted)
  registry.length = 0
  assert.deepEqual(await workbench.create(first), a, 'a lost create response can be recovered after workspace deregistration')
  await assert.rejects(() => workbench.create({ ...first, requestId: 'new-unregistered' }), { code: 'super-agent/workspace-unavailable' })
})

test('stop runs while a Worker is waiting, and a late report cannot resurrect the ticket', async t => {
  let observedStops = 0
  let finish
  const { workbench } = await setup(t, {
    dispose() { finish?.() },
    stop() { observedStops++ },
    async run({ observedStarted }) {
      observedStarted()
      await new Promise(resolve => { finish = resolve })
      return { kind: 'report', report: 'Late result' }
    },
  })
  const ticket = await workbench.create(first)
  const row = () => workbench.list().find(item => item.id === ticket.id)
  const running = await until(row, item => item.status === 'running')
  assert.equal(workbench.stop(change(running, 'stop')).status, 'stopping')
  const stopped = await until(row, item => item.status === 'stopped')
  assert.equal(observedStops, 1)
  finish()
  await delay(20)
  assert.deepEqual(row(), stopped)
})

test('questions and answers bind the actual question revision', async t => {
  const worker = { ...defaultWorker, run({ effect, observedStarted }) {
    observedStarted()
    return effect.text ? { kind: 'report', report: `Answer ${effect.text}` } : { kind: 'question', text: 'What is the audience?' }
  } }
  const { workbench } = await setup(t, worker)
  const firstTicket = await workbench.create(first)
  const row = () => workbench.list().find(item => item.id === firstTicket.id)
  const waiting = await until(row, item => item.status === 'waiting')
  assert.throws(() => workbench.answer({ ...change(waiting, 'old'), questionId: waiting.question.id, questionRevision: waiting.question.revision + 1, text: 'Team' }), { code: 'domain/version-conflict' })
  workbench.answer({ ...change(waiting, 'answer'), questionId: waiting.question.id, questionRevision: waiting.question.revision, text: 'Team' })
  const revised = await until(row, item => item.status === 'needs-review')
  assert.equal(revised.candidate.report, 'Answer Team')
})

test('known results survive domain commit failure with follow-up pending, without rerunning either provider call', async t => {
  const executions = []
  const attempts = new Map()
  const failures = []
  const { workbench, domain } = await setup(t, {
    ...defaultWorker,
    run({ effect, observedStarted }) {
      executions.push(effect.id)
      observedStarted({ recorded: true })
      return { kind: 'report', report: effect.text ?? 'Initial report' }
    },
  }, {
    retryMs: 85,
    wrapDomain: store => ({ ...store,
      onFailure(args) { failures.push(args); return store.onFailure(args) },
      onResult(args) {
        const n = (attempts.get(args.effectId) ?? 0) + 1
        attempts.set(args.effectId, n)
        if (n === 1) throw new Error('injected commit failure before acknowledgement')
        const accepted = store.onResult(args)
        if (args.report === 'Follow-up' && n === 2) throw new Error('injected lost committed acknowledgement')
        return accepted
      },
    }),
  })
  const submitted = await workbench.create(first)
  const row = () => domain.get(submitted.id)
  await until(() => attempts.size, n => n === 1)
  const running = row()
  const [initialId] = executions
  assert.equal(running.status, 'running')
  assert.equal(domain.nextEffect({ kind: 'run' }).id, initialId, 'the same claimed effect stays at the head')
  workbench.input({ ...change(running, 'during-commit-retry'), text: 'Follow-up' })
  assert.equal(row().inputs[0].state, 'registered')
  assert.deepEqual(executions, [initialId])
  await until(() => attempts.size, n => n === 2)
  assert.equal(row().inputs[0].state, 'recorded', 'the native receipt persists before the follow-up result')
  const settled = await until(row, ticket => ticket.status === 'needs-review')
  assert.equal(settled.candidate.report, 'Follow-up')
  assert.equal(settled.inputs[0].state, 'responded')
  assert.equal(executions.length, 2)
  assert.equal(new Set(executions).size, 2)
  assert.equal(attempts.get(initialId), 2)
  await until(() => attempts.get(executions[1]), n => n === 3)
  assert.deepEqual(failures, [], 'SQLite failures do not become Worker failures')
  assert.equal(domain.nextEffect(), undefined)
})

test('the pump automatically recovers independent queue read and claim failures with backoff', async t => {
  let reads = 0
  let claims = 0
  let runs = 0
  const errors = []
  const { workbench, domain } = await setup(t, {
    ...defaultWorker,
    run(args) { runs++; return defaultWorker.run(args) },
  }, {
    retryMs: 45, maxRetryMs: 65,
    reportError: message => errors.push(message),
    wrapDomain: store => ({ ...store,
      nextEffect(args) {
        if (args.kind === 'run' && ++reads === 1) throw new Error('injected transient read error')
        return store.nextEffect(args)
      },
      claimEffect(effect) {
        if (effect.kind === 'run' && ++claims === 1) throw new Error('injected transient claim error')
        return store.claimEffect(effect)
      },
    }),
  })
  const submitted = await workbench.create(first)
  await until(() => errors.length, n => n === 1)
  for (let i = 0; i < 12; i++) workbench.start()
  await Promise.resolve()
  assert.equal(reads, 1, 'explicit wake requests cannot bypass lane backoff')
  const settled = await until(() => domain.get(submitted.id), ticket => ticket.status === 'needs-review')
  assert.equal(settled.candidate.report, 'Same title: initial report')
  assert.equal(claims, 2)
  assert.equal(errors.length, 2)
  assert.equal(runs, 1)
})

test('stop lane progresses through a run-pump fault and failed confirmation remains uncertain', async t => {
  let stops = 0
  let runFaults = 0
  const { workbench, domain } = await setup(t, {
    ...defaultWorker,
    run() { assert.fail('the stopped ticket must not run') },
    stop() { if (++stops === 1) throw new Error('injected native cancellation failure') },
  }, {
    retryMs: 75,
    wrapDomain: store => ({ ...store,
      nextEffect(args) {
        if (args.kind === 'run') { runFaults++; throw new Error('injected unavailable run lane') }
        return store.nextEffect(args)
      },
    }),
  })
  const ticket = await workbench.create(first)
  await until(() => runFaults, n => n > 0)
  workbench.stop(change(ticket, 'stop-fails'))
  const failed = await until(() => domain.get(ticket.id), item => item.status === 'stopping' && item.executionUncertain)
  assert.match(failed.error, /could not confirm/)
  workbench.stop(change(failed, 'stop-again'))
  await until(() => domain.get(ticket.id), item => item.status === 'stopped')
  assert.equal(stops, 2)
})

test('disposal fences pending outcome retries, leaving the effect durable for restart', async t => {
  let attempts = 0
  const { workbench, domain } = await setup(t, defaultWorker, {
    retryMs: 60,
    wrapDomain: store => ({ ...store, onResult() { attempts++; throw new Error('injected database outage') } }),
  })
  const ticket = await workbench.create(first)
  await until(() => attempts, n => n === 1)
  await workbench.close()
  await delay(100)
  assert.equal(attempts, 1)
  assert.equal(domain.get(ticket.id).status, 'running')
  assert.equal(domain.nextEffect().claimed, true)
})

test('a fresh native request waits for transient pre-provider receipt persistence', async t => {
  let receipts = 0
  let providerCalls = 0
  const { workbench, domain } = await setup(t, {
    ...defaultWorker,
    async run({ ticket, observedStarted }) {
      await observedStarted({ recorded: true, signal: AbortSignal.timeout(800) })
      assert.equal(domain.get(ticket.id).status, 'running')
      assert.equal(receipts, 2)
      providerCalls++
      return { kind: 'report', report: 'Recorded before execution' }
    },
  }, {
    retryMs: 25,
    wrapDomain: store => ({ ...store, onRunning(args) {
      assert.equal(args.recorded, true)
      if (++receipts === 1) throw new Error('injected receipt commit outage')
      return store.onRunning(args)
    } }),
  })
  const ticket = await workbench.create(first)
  await until(() => receipts, n => n === 1)
  assert.equal(providerCalls, 0)
  const settled = await until(() => domain.get(ticket.id), item => item.status === 'needs-review')
  assert.equal(settled.candidate.report, 'Recorded before execution')
  assert.equal(providerCalls, 1)
})

test('reopened claims reconcile against the original binding without reauthorizing a fresh run', async t => {
  let reads = 0
  let launches = 0
  const { workbench, registry, domain } = await setup(t, {
    ...defaultWorker,
    run() { launches++; assert.fail('recovery must not call the provider') },
    reconcile({ ticket, effect }) {
      reads++
      assert.equal(ticket.workspacePath, effect.workspacePath)
      assert.equal(ticket.workerSessionCreated, true)
      assert.equal(effect.firstClaim, false)
      return { kind: 'report', report: 'Recovered original result' }
    },
  })
  const ticket = domain.submit({ ...first, workspacePath: registry[0].path })
  const effect = domain.claimEffect(domain.nextEffect())
  domain.markWorkerBound({ ...effect, effectId: effect.id })
  registry.length = 0
  workbench.start()
  const settled = await until(() => domain.get(ticket.id), item => item.status === 'needs-review')
  assert.equal(settled.candidate.report, 'Recovered original result')
  assert.equal(reads, 1)
  assert.equal(launches, 0)
})
