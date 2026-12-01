import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const anchor = process.env.DSH_INSTALL_DIR
const requireDsh = anchor && createRequire(join(anchor, 'package.json'))
const load = name => import(pathToFileURL(requireDsh.resolve(`@deepseek-ai/${name}`)).href)
const ns = 'superAgent'

test('native Loader → strict Gateway → production workbench → native Worker → versioned review', { skip: !anchor }, async t => {
  const { Context } = await load('cordis')
  const { LlmAdapter } = await load('dsh-llm')
  const root = await mkdtemp(join(tmpdir(), 'sa-native-'))
  const ctx = new Context()
  t.after(async () => {
    try { await ctx.fiber.dispose() }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  const cwd0 = join(root, '报告 workspace')
  await mkdir(cwd0)
  const cwd = await realpath(cwd0)
  ctx.baseUrl = pathToFileURL(fileURLToPath(new URL('../../package.json', import.meta.url))).href
  const add = async (name, config) => { const plug = await load(name); const fiber = ctx.plugin(plug.default ?? plug, config); await fiber.await() }
  await add('cordis-plugin-loader', { baseUrl: ctx.baseUrl })
  for (const name of ['dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-system-prompt', 'dsh-tools', 'dsh-llm']) await add(name)
  await add('dsh-session-persistence-jsonl', { root: join(root, 'sessions'), compression: 'none' })
  await add('dsh-agent-loop', { agents: [], maxParallelToolCalls: 1 })
  await add('dsh-agent-preset-registry', { default: 'regular-fixture' })
  await add('dsh-agent-default-model', { provider: 'fixture', model: 'deterministic' })
  await add('dsh-typert-registry')
  await add('dsh-api-remote-access')
  await add('dsh-credentials-local', { path: join(root, 'creds.yaml'), watch: false })
  await add('dsh-client-connection')
  await add('dsh-api-gateway')
  const registry = { id: 'work', title: 'Fixture', path: cwd, async attachSession(id) { assert.equal(ctx.sessions.get(id).header.cwd, cwd) } }
  ctx.provide('profileContext', { dir: root })
  await ctx.plugin(child => child.provide('workspaceRegistry', { archivedSessionIds: [], list: () => [registry], get: id => id === 'work' ? registry : undefined })).await()
  let reports = 0
  const followStarted = Promise.withResolvers()
  const releaseFollow = Promise.withResolvers()
  await ctx.plugin({ inject: ['llm'], apply(child) {
    child.llm.registerAdapter(['fixture'], new class extends LlmAdapter {
      async *stream(options) {
        assert.equal(options.tools?.length ?? 0, 0)
        const revision = ++reports
        if (revision === 2) {
          followStarted.resolve()
          await Promise.race([releaseFollow.promise, delay(1500, undefined, { ref: false })])
        }
        const text = JSON.stringify({ kind: 'report', report: `Candidate revision ${revision}` })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
  } }).await()

  await ctx.loader.create({ id: 'sa-vertical', name: '@local/dsh-superagent' })
  await ctx.loader.await()
  await add('dsh-typert-loader', { packages: [] })
  assert(ctx.typert.local.get(`${ns}/list`))
  assert(ctx.typert.local.get(`${ns}/activity`))
  const call = (method, request, peer = ctx.connection.browserPeer) => ctx.typertGateway.invoke({ namespace: ns, method, args: request ? { request } : {}, peer })
  const coordinator = ctx.superAgent.workbench
  assert(coordinator, 'native coordinator remains internal to Host')
  for (const method of ['create', 'input', 'answer', 'review', 'stop', 'retry', 'workspaces']) {
    assert.equal(ctx.typert.local.get(`${ns}/${method}`), undefined)
    assert.equal(typeof ctx.superAgent[method], 'undefined')
    await assert.rejects(call(method, { requestId: 'forbidden' }))
  }
  async function settled() {
    for (let i = 0; i < 160; i++) {
      const [ticket] = await call('list')
      if (ticket?.status === 'blocked') assert.fail(ticket.error)
      if (ticket?.status === 'needs-review') return ticket
      await delay(10)
    }
    assert.fail('No submitted Worker result')
  }
  const req = { requestId: 'new', title: 'Smoke', workspaceId: 'work', objective: 'Write a generic one-line report.', acceptance: 'One line' }
  const apiPeer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  await assert.rejects(call('list', undefined, apiPeer), { code: 'super-agent/browser-only' })
  const created = await coordinator.create(req)
  assert.equal(created.status, 'queued')
  const first = await settled()
  assert.equal(first.candidate.report, 'Candidate revision 1')
  assert.equal(first.workerSessionId, created.workerSessionId)
  await coordinator.input({ requestId: 'follow', ticketId: first.id, expectedVersion: first.version, text: 'Add one detail.' })
  try {
    await Promise.race([followStarted.promise, delay(1500, undefined, { ref: false }).then(() => assert.fail('No native follow-up provider request'))])
    const [running] = await call('list')
    assert.equal(running.status, 'running')
    assert.equal(running.inputs[0].state, 'recorded', 'native durable input is recorded before the provider can return')
  } finally { releaseFollow.resolve() }
  const second = await settled()
  assert.equal(second.candidate.report, 'Candidate revision 2')
  assert.equal(second.workerSessionId, created.workerSessionId)
  assert.equal(second.inputs[0].state, 'responded')
  assert.equal(reports, 2)
  const action = { requestId: 'accept', ticketId: second.id, expectedVersion: second.version, candidateRevision: second.candidate.revision, decision: 'approve' }
  assert.throws(() => coordinator.review({ ...action, candidateRevision: first.candidate.revision }), { code: 'domain/version-conflict' })
  assert.equal((await coordinator.review(action)).status, 'completed')
  assert.equal((await call('list'))[0].status, 'completed')
  await assert.rejects(call('activity', undefined, apiPeer), { code: 'super-agent/browser-only' })
  const overview = await call('activity')
  assert.equal(overview.streams.length, 1)
  const [stream] = overview.streams
  assert.equal(stream.ticketId, first.id)
  assert.equal(stream.roles.worker, 'idle')
  assert.equal(stream.roles.router, 'unknown')
  assert.equal(stream.events.filter(event => event.role === 'worker' && event.kind === 'turn-completed').length, 2)
  assert(!JSON.stringify(overview).includes('Add one detail.'))
})
