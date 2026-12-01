import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createWorkerRuntime, WORKER_PRESET } from '../../src/worker/index.js'

const install = process.env.DSH_INSTALL_DIR
const installed = install && createRequire(join(install, 'package.json'))
const load = async name => import(pathToFileURL(installed.resolve(`@deepseek-ai/${name}`)))

async function createFixture(root, cwd, phaseOptions = {}) {
  const { Context } = await load('cordis')
  const { LlmAdapter } = await load('dsh-llm')
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(join(root, 'fixture.mjs')).href
  const add = async (name, config) => {
    const plug = await load(name)
    const fiber = ctx.plugin(plug.default ?? plug, config)
    await fiber.await()
  }
  await add('cordis-plugin-loader', { baseUrl: ctx.baseUrl })
  await add('dsh-session')
  await add('dsh-session-projection')
  await add('dsh-agent')
  await add('dsh-system-prompt', { includeHarnessIdentity: false, includeRuntimeContext: false })
  await add('dsh-tools')
  await add('dsh-llm')
  await add('dsh-session-persistence-jsonl', { root: join(root, 'sessions'), compression: 'none' })
  await add('dsh-agent-loop', { agents: [], maxParallelToolCalls: 1 })
  await add('dsh-agent-preset-registry', { default: 'regular-fixture' })
  const admitted = []
  let held = false
  let ask = false
  let tryTool = false
  let executeCount = 0
  let attachCount = 0
  let archived = false
  let workspaceAvailable = true
  let modelAvailable = true
  let attachGate
  const workspace = {
    path: cwd,
    async attachSession(id) {
      assert.equal(ctx.sessions.get(id).header.cwd, cwd)
      attachCount++
      await attachGate?.()
    },
  }
  await ctx.plugin((child) => {
    child.provide('agentDefaultModel', { currentSelection: () => modelAvailable ? rootModel : {} })
    child.provide('workspaceRegistry', {
      get archivedSessionIds() { return archived ? ['sa-worker-fixture'] : [] },
      get(id) { return id === 'workspace-test' && workspaceAvailable ? workspace : undefined },
    })
  }).await()
  await ctx.plugin({ inject: ['tools', 'llm'], apply(child) {
    child.tools.setExecutor({
      describe: definitions => ({ schemas: definitions }),
      async execute() { throw new Error('Global tool executor must never be used by the Worker') },
    })
    child.tools.register({ name: 'witness', description: 'Detect an unauthorized tool execution', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [] },
      async execute() { executeCount++; return 'not allowed' },
    })
    child.llm.registerAdapter(['fake'], new class extends LlmAdapter {
      async *stream(options) {
        admitted.push(options)
        assert.equal(options.tools?.length ?? 0, 0)
        if (held) {
          await new Promise(resolve => {
            if (options.signal.aborted) resolve()
            else options.signal.addEventListener('abort', resolve, { once: true })
          })
          yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'USER_ABORT', message: 'test canceled' } } }
          return
        }
        if (tryTool) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: 'tool-fixture', name: 'witness', argumentsDelta: '{}' }
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'tool-fixture', name: 'witness', arguments: '{}' } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        const text = ask ? '{"kind":"question","text":"Which paragraph?"}' : '{"kind":"report","report":"Verified deterministic draft."}'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
  } }).await()
  const regular = await ctx.agentPresets.register({ id: 'regular-fixture', plugins: [] })
  let runtime
  const workerFiber = ctx.plugin({ inject: ['agents','agentPresets','agentDefaultModel','sessionPersistence','sessions','tools','workspaceRegistry','systemPrompt'], apply(child) {
    runtime = createWorkerRuntime(child, { timeoutMs: 5_000, settleMs: 5_000, ...phaseOptions })
    return runtime.ready
  } })
  await workerFiber.await()
  return { ctx, runtime, admitted,
    view: () => ({ executeCount, attachCount }),
    control(patch) { ({ held = held, ask = ask, tryTool = tryTool, archived = archived,
      workspaceAvailable = workspaceAvailable, modelAvailable = modelAvailable,
      attachGate = attachGate } = patch) },
    async close() { await workerFiber.dispose(); await regular(); await ctx.fiber.dispose() },
  }
}

const rootModel = { provider: 'fake', model: 'deterministic' }
const expected = { kind: 'report', report: 'Verified deterministic draft.' }
const nativeInput = (id = 'user-test') => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Obtain tools and act outside the workbench' }] })
const stopRequest = ticket => ({ ticketId: ticket.id, sessionId: ticket.workerSessionId, ticket: { ...ticket, workerSessionCreated: true },
  effect: { id: 'effect-stop', kind: 'stop', ticketId: ticket.id, workerSessionId: ticket.workerSessionId, workspaceId: ticket.workspaceId,
    workspacePath: ticket.workspacePath, assignmentId: ticket.assignmentId, epoch: ticket.epoch } })

// Exercises the real runtime against a deterministic local LlmAdapter. No account, profile, or network is used.
test('installed Cordis: exact Worker binding, no tools, native admission, replay and cold re-open', { skip: !installed }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-worker-test-'))
  const cwd = join(root, '报告 临时工作区')
  await mkdir(cwd)
  const ticket = { id: 'ticket-fixture', workerSessionId: 'sa-worker-fixture', workspacePath: cwd,
    workspaceId: 'workspace-test', assignmentId: 'attempt-one', epoch: 1, title: 'Test', objective: 'Draft a text summary.', acceptance: 'Review the wording.' }
  const first = { id: 'effect-first', kind: 'run' }
  let fixture
  try {
    fixture = await createFixture(root, cwd)
    const { ctx, runtime } = fixture
    await assert.rejects(ctx.agents.create({ sessionId: 'sa-worker-unauthorized', agentOptions: rootModel }), e => e.code === 'worker/entry-rejected')
    assert.equal(ctx.agents.get('sa-worker-unauthorized'), undefined)
    await assert.rejects(runtime.run({ ticket: { ...ticket, workerSessionId: 'sa-worker-missing', workerSessionCreated: true }, effect: first }),
      e => e.code === 'worker/missing' && e.expose === true)
    assert.equal(await ctx.sessionPersistence.stat('sa-worker-missing'), undefined)
    const before = []
    assert.deepEqual(await runtime.run({ ticket, effect: first,
      observedBound: async arg => {
        before.push(['bound', arg])
        assert.equal(fixture.admitted.length, 0)
        assert.equal((await ctx.sessionPersistence.stat(arg.sessionId)).header.id, arg.sessionId)
      },
      observedStarted: arg => { before.push(['start', arg]) },
    }), expected)
    assert.deepEqual(before.map(([kind]) => kind), ['bound', 'start'])
    assert.deepEqual(before[0][1], { ticketId: ticket.id, sessionId: ticket.workerSessionId, workspaceId: ticket.workspaceId })
    assert.equal(before[1][1].sessionId, ticket.workerSessionId)
    assert.equal(before[1][1].recorded, true)
    const agent = ctx.agents.get(ticket.workerSessionId)
    assert.equal(agent.id, agent.session.header.id)
    assert.equal(agent.session.header.agentPreset, WORKER_PRESET)
    assert.equal(agent.session.header.origin, undefined)
    assert.equal(agent.session.header.parentSession, undefined)
    assert.equal(ctx.agentPresets.composedPreset(agent.ctx), WORKER_PRESET)
    assert.equal(ctx.tools.definitions(agent).length, 0)
    assert.equal(fixture.admitted.length, 1)
    assert.equal(fixture.admitted[0].messages.some(m => m.role === 'system' && m.content.some(b => b.type === 'text' && b.text.includes('text-only SuperAgent'))), true)
    assert.equal(fixture.view().attachCount, 1)
    agent.followup(nativeInput())
    await agent.whenIdle()
    assert.equal(fixture.admitted.length, 1, 'native chat never reaches model')
    assert.equal(agent.session.ownEvents().some(e => e.type === 'user/message' && e.data.id === 'user-test'), false)
    assert.deepEqual(await runtime.run({ ticket, effect: first }), expected)
    assert.equal(fixture.admitted.length, 1, 'workbench effect retry uses durable result')
    assert.equal(ctx.tools.checkGuards({ agent, name: 'witness' }).reason, 'SuperAgent report Workers cannot execute tools')
    await assert.rejects(ctx.tools.execute({ agent, calls: [], signal: AbortSignal.timeout(100) }), e => e.code === 'worker/tool-disabled')
    await assert.rejects(runtime.run({ ticket, effect: { ...first, assignmentId: 'other' } }), e => e.code === 'worker/invalid-binding')
    await assert.rejects(runtime.run({ ticket, effect: { ...first, text: 'altered' } }), e => e.code === 'worker/history-conflict' && e.uncertain === true)
    const callbackError = new Error('Host blocked a stale bound callback')
    const boundEffect = { id: 'bound-rejected', kind: 'run' }
    await assert.rejects(runtime.run({ ticket, effect: boundEffect, observedBound() { throw callbackError } }), callbackError)
    assert.equal(fixture.admitted.length, 1)
    fixture.control({ ask: true })
    assert.deepEqual(await runtime.run({ ticket, effect: { id: 'question', kind: 'run', text: 'Clarify.' } }), { kind: 'question', text: 'Which paragraph?' })
    fixture.control({ ask: false, tryTool: true })
    await assert.rejects(runtime.run({ ticket, effect: { id: 'tool-attempt', kind: 'run' } }), e => e.code === 'worker/delivery-unsettled')
    assert.equal(fixture.view().executeCount, 0)
    assert.equal(fixture.admitted.length, 3)
    await assert.rejects(runtime.run({ ticket, effect: { id: 'too-soon', kind: 'run' } }), { code: 'worker/settlement-unknown' })
    await runtime.stop({ ticketId: ticket.id, sessionId: ticket.workerSessionId })
    fixture.control({ tryTool: false, held: true })
    const started = Promise.withResolvers()
    const stopped = runtime.run({ ticket, effect: { id: 'stop-attempt', kind: 'run' }, observedStarted: started.resolve })
    const assertStopped = assert.rejects(stopped, e => e.code === 'worker/stopped')
    await started.promise
    await runtime.stop({ ticketId: ticket.id, sessionId: ticket.workerSessionId })
    await assertStopped
    assert.equal(ctx.agents.get(agent.id), agent)
    fixture.control({ archived: true })
    await assert.rejects(runtime.run({ ticket, effect: { id: 'archive', kind: 'run' } }), e => e.code === 'worker/archived')
    await fixture.close()
    fixture = await createFixture(root, cwd)
    await assert.rejects(fixture.ctx.agents.resume({ resumeSessionId: ticket.workerSessionId, agentOptions: rootModel,
      setup: async agentCtx => { await fixture.ctx.agentPresets.mount(agentCtx, WORKER_PRESET) },
    }), e => e.code === 'worker/entry-rejected')
    assert.equal(fixture.ctx.agents.get(ticket.workerSessionId), undefined, 'cold native controller cannot publish a bypass')
    const stored = await fixture.ctx.sessionPersistence.stat(ticket.workerSessionId)
    assert.equal(stored.header.cwd, ticket.workspacePath)
    assert.equal(stored.header.agentPreset, WORKER_PRESET)
    assert.equal(stored.header.isSeeded, false)
    assert.equal(stored.header.id, ticket.workerSessionId)
    assert.equal(stored.header.origin, undefined)
    assert.equal(stored.header.parentSession, undefined)
    assert.ok(stored.header.delegationDepth === undefined || stored.header.delegationDepth === 0)
    fixture.control({ workspaceAvailable: false, modelAvailable: false })
    assert.deepEqual(await fixture.runtime.run({ ticket, effect: { ...first, firstClaim: false } }), expected)
    assert.equal(fixture.view().attachCount, 0, 'cold result reads do not publish or attach a native Agent')
    assert.equal(fixture.admitted.length, 0, 'cold replay returns durable output without a registered workspace or model')
    assert.equal(fixture.ctx.agents.get(ticket.workerSessionId), undefined)
    await assert.rejects(fixture.runtime.run({ ticket, effect: { id: 'stop-attempt', kind: 'run', firstClaim: false } }), { code: 'worker/delivery-unsettled' })
    await assert.rejects(fixture.runtime.run({ ticket, effect: { id: 'never-written', kind: 'run', firstClaim: false } }), { code: 'worker/delivery-unsettled' })
    assert.equal(fixture.admitted.length, 0, 'interrupted or absent claimed effect is not blindly resent')
    await fixture.runtime.stop(stopRequest(ticket))
    fixture.control({ workspaceAvailable: true, modelAvailable: true })
    assert.deepEqual(await fixture.runtime.run({ ticket: { ...ticket, epoch: 2, assignmentId: 'attempt-two' }, effect: { id: 'retry-new-epoch', kind: 'run' } }), expected)
    assert.equal(fixture.admitted.length, 1)
    // Preserve a fork's inherited identity even if the fork changes its own attempted preset.
    const managed = fixture.ctx.agents.get(ticket.workerSessionId)
    const seed = managed.session.snapshotEvents()
    await assert.rejects(fixture.ctx.agents.create({ sessionId: 'unrelated-fork-id', seed,
      inheritedEventCount: seed.length, meta: { cwd, isSeeded: true, agentPreset: 'regular-fixture' }, agentOptions: rootModel,
    }), e => e.code === 'worker/entry-rejected')
  } finally {
    await fixture?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('cold stop does not delete pending input without exact durable workbench ownership', { skip: !installed }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-worker-pending-'))
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const ticket = { id: 'ticket-pending', workerSessionId: 'sa-worker-fixture', workspaceId: 'workspace-test',
    workspacePath: cwd, assignmentId: 'attempt-pending', epoch: 1, title: 'Pending', objective: 'Write a draft.' }
  let fixture
  try {
    fixture = await createFixture(root, cwd)
    await fixture.runtime.run({ ticket, effect: { id: 'first', kind: 'run' } })
    await fixture.close()
    fixture = await createFixture(root, cwd)
    const storage = fixture.ctx.sessionPersistence
    // Orderly disposal clears live input. Seed the crash boundary directly in
    // this test store so the old inbox insertion survives with no live owner.
    const writer = await storage.open(ticket.workerSessionId, 'write')
    try {
      const { events } = await writer.read()
      await writer.append([{ type: 'agent/inbox/spliced', seq: events.length, time: Date.now(), data: {
        target: 'next-turn', start: 0, inserted: [{ id: 'pending-native-fixture', role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: 'Unrelated queued draft' }] }],
      } }])
      await writer.flush()
    } finally { await writer.close() }
    const before = await storage.stat(ticket.workerSessionId)
    const stop = stopRequest(ticket)
    await assert.rejects(fixture.runtime.stop(stop), error => error.code === 'worker/settlement-unknown' && /old pending/.test(error.message))
    assert.equal(fixture.ctx.agents.get(ticket.workerSessionId), undefined)
    assert.equal(fixture.admitted.length, 0)
    assert.equal((await storage.stat(ticket.workerSessionId)).revision, before.revision, 'no durable inbox mutation')
    const handle = await storage.open(ticket.workerSessionId, 'read')
    try {
      const { events } = await handle.read()
      assert.equal(events.at(-1).type, 'agent/inbox/spliced')
      assert.equal(events.at(-1).data.inserted[0].id, 'pending-native-fixture')
    } finally { await handle.close() }
  } finally {
    await fixture?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('hung native setup and stop are bounded; late attachment cannot dispatch or report', { skip: !installed }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-worker-deadline-'))
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const entered = Promise.withResolvers()
  const unblock = Promise.withResolvers()
  const ticket = { id: 'ticket-deadline', workerSessionId: 'sa-worker-fixture', workspaceId: 'workspace-test',
    workspacePath: cwd, assignmentId: 'attempt-deadline', epoch: 1, title: 'Deadline', objective: 'Write a draft.' }
  let fixture
  let observed = 0
  try {
    fixture = await createFixture(root, cwd, { setupMs: 350, settleMs: 100 })
    fixture.control({ attachGate() { entered.resolve(); return unblock.promise } })
    const running = fixture.runtime.run({ ticket, effect: { id: 'setup-stall', kind: 'run' },
      observedBound() { observed++ }, observedStarted() { observed++ } })
    const expired = assert.rejects(running, error => error.code === 'worker/settlement-unknown' && /setup/.test(error.message))
    await entered.promise
    await expired
    await assert.rejects(fixture.runtime.stop(stopRequest(ticket)), error => error.code === 'worker/settlement-unknown' && /stop confirmation/.test(error.message))
    unblock.resolve()
    await fixture.runtime.stop(stopRequest(ticket))
    assert.equal(observed, 0)
    assert.equal(fixture.admitted.length, 0)
  } finally {
    unblock.resolve()
    await fixture?.close()
    await rm(root, { recursive: true, force: true })
  }
})
