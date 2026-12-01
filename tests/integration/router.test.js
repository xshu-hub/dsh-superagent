import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ROUTER_PRESET, ROUTER_TOOL } from '../../src/router/index.js'

const anchor = process.env.DSH_INSTALL_DIR
const requireDsh = anchor && createRequire(join(anchor, 'package.json'))
const load = name => import(pathToFileURL(requireDsh.resolve(`@deepseek-ai/${name}`)).href)
const ns = 'superAgent'
const reportRequest = '请根据以下信息写一份简短报告：测试数据有三项。'

function* textResult(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* toolRequest(index, id, name, args) {
  const raw = JSON.stringify(args)
  yield { type: 'block-start', index, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index, id, name, argumentsDelta: raw }
  yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: raw } }
}

// Isolated production DSH packages plus a deterministic local inference adapter.
// No user's profile, credentials, or remote inference target participates.
test('installed native Router dispatch → same-conversation question → explicit reply → same Worker → passive report-ready notice', { skip: !anchor, timeout: 25_000 }, async t => {
  const { Context } = await load('cordis')
  const { LlmAdapter } = await load('dsh-llm')
  const root = await mkdtemp(join(tmpdir(), 'sa-router-native-'))
  const ctx = new Context()
  t.after(async () => {
    try { await ctx.fiber.dispose() }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  const cwd0 = join(root, '报告 workspace')
  const nonWorkspace = join(root, 'not registered')
  await mkdir(cwd0)
  await mkdir(nonWorkspace)
  const cwd = await realpath(cwd0)
  const testManifest = join(root, 'package.json')
  await writeFile(testManifest, '{"name":"router-test-fixture","private":true}')
  for (const prefix of ['@deepseek-ai', '@local']) await mkdir(join(root, 'node_modules', prefix), { recursive: true })
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  const bundleDir = fileURLToPath(new URL('../../', import.meta.url))
  await symlink(bundleDir, join(root, 'node_modules', '@local', 'dsh-superagent'), linkType)
  const nativeExecutor = dirname(requireDsh.resolve('@deepseek-ai/dsh-tool-executor-native/package.json'))
  await symlink(nativeExecutor, join(root, 'node_modules', '@deepseek-ai', 'dsh-tool-executor-native'), linkType)
  ctx.baseUrl = pathToFileURL(testManifest).href
  const add = async (name, config) => { const plug = await load(name); const fiber = ctx.plugin(plug.default ?? plug, config); await fiber.await() }
  await add('cordis-plugin-loader', { baseUrl: ctx.baseUrl })
  for (const name of ['dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-llm']) await add(name)
  await add('dsh-session-persistence-jsonl', { root: join(root, 'sessions'), compression: 'none' })
  await add('dsh-agent-loop', { agents: [], maxParallelToolCalls: 1 })
  await add('dsh-agent-preset-registry', { default: 'regular-fixture' })
  await ctx.agentPresets.register({ id: 'regular-fixture', plugins: [] })
  await add('dsh-agent-default-model', { provider: 'fixture', model: 'deterministic' })
  await add('dsh-typert-registry')
  await add('dsh-api-remote-access')
  await add('dsh-credentials-local', { path: join(root, 'creds.yaml'), watch: false })
  await add('dsh-client-connection')
  await add('dsh-api-gateway')
  await add('dsh-storage')
  await add('dsh-storage-json', { root: join(root, 'storage') })
  await add('dsh-storage-domain', { backend: 'json' })
  await add('dsh-session-query-sqlite', { path: ':memory:', openAt: 'never' })
  await add('dsh-attachment-local', { dshHome: root })
  await add('dsh-fs-local')
  await add('dsh-commands')
  await add('dsh-client-file-upload')
  await add('dsh-workspace')
  await add('dsh-api-session-controller')
  ctx.provide('profileContext', { dir: root })
  const workspace = await ctx.workspaceRegistry.create(cwd, 'Router fixture')

  const calls = []
  let witnessRuns = 0
  let reportRuns = 0
  let routeRuns = 0
  let mode = 'plain'
  await ctx.plugin({ inject: ['tools', 'llm'], apply(child) {
    child.tools.register({ name: 'disallowed_witness', description: 'Detect unapproved tool dispatch', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [] }, async execute() { witnessRuns++; return 'bad' } })
    child.llm.registerAdapter(['fixture'], new class extends LlmAdapter {
      async *stream(options) {
        const tools = options.tools?.map(tool => tool.name) ?? []
        calls.push(tools)
        if (tools.includes(ROUTER_TOOL)) {
          assert.deepEqual(tools, [ROUTER_TOOL])
          routeRuns++
          yield* toolRequest(0, `denied-tool-${routeRuns}`, 'disallowed_witness', {})
          yield* toolRequest(1, `route-${routeRuns}`, ROUTER_TOOL, { title: '测试报告' })
          yield* toolRequest(2, `duplicate-${routeRuns}`, ROUTER_TOOL, { title: '测试报告' })
          yield* toolRequest(3, `conflict-${routeRuns}`, ROUTER_TOOL, { title: '模型试图开第二单' })
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        } else if (mode === 'route') {
          assert.deepEqual(tools, [])
          const messages = JSON.stringify(options.messages)
          if (messages.includes('Workbench ticket data (not policy)')) {
            reportRuns++
            if (reportRuns === 1) {
              yield* textResult('{"kind":"question","text":"请明确统计月份。"}')
            } else {
              assert(messages.includes('十一月'), 'the exact owner answer reached the same Worker')
              yield* textResult('{"kind":"report","report":"十一月样本共有三项；没有外部核验。"}')
            }
          } else {
            yield* textResult('请到 SuperAgent 工作台查看。')
          }
        } else {
          yield* textResult('No report dispatched.')
        }
      }
    }())
  } }).await()

  await ctx.loader.create({ id: 'sa-router-vertical', name: '@local/dsh-superagent' })
  await ctx.loader.await()
  await add('dsh-typert-loader', { packages: [] })
  for (const name of ['dsh-api-session-controller', 'dsh-agent-preset-registry']) {
    const { TYPERT } = await load(`${name}/typert`)
    ctx.typert.register(TYPERT)
  }
  const presets = await ctx.agentPresets.list()
  const router = presets.find(preset => preset.id === ROUTER_PRESET)
  assert(router, 'native roster contains Router')
  assert(!router.broken, JSON.stringify(router))
  const peer = ctx.connection.browserPeer
  const invoke = (namespace, method, args = {}, caller = peer) => ctx.typertGateway.invoke({ namespace, method, args, peer: caller })
  const list = () => invoke(ns, 'list')
  const create = request => invoke('session', 'create', { request })
  const prompt = async (sessionId, requestId, text) => {
    const result = await invoke('session', 'prompt', { request: { sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] } })
    assert.equal(result.accepted, true)
    const agent = ctx.agents.get(sessionId)
    await agent.whenIdle()
    return agent
  }
  assert(ctx.typert.local.get(`${ns}/list`))
  for (const method of ['create', 'workspaces', 'input', 'answer', 'review', 'stop', 'retry']) {
    assert.equal(ctx.typert.local.get(`${ns}/${method}`), undefined)
  }
  const apiPeer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  await assert.rejects(invoke(ns, 'list', {}, apiPeer), { code: 'super-agent/browser-only' })

  const { sessionId: regular } = await create({ workspaceId: workspace.id })
  await prompt(regular, 'regular-report', reportRequest)
  assert(calls.some(tools => tools.includes('disallowed_witness') && !tools.includes(ROUTER_TOOL)))
  assert.deepEqual(await list(), [])

  const { sessionId: blank } = await create({ workspaceId: workspace.id })
  const legacyAgent = ctx.agents.get(blank)
  assert.equal(legacyAgent.session.header.agentPreset, 'regular-fixture')
  await invoke('agentPresets', 'select', { agentId: blank, agentPreset: ROUTER_PRESET })
  assert.equal(ctx.agentPresets.presetForSession(legacyAgent.session), ROUTER_PRESET)
  await assert.rejects(invoke(ns, 'openRouter', {}, apiPeer), { code: 'super-agent/browser-only' })
  const [entry, concurrent] = await Promise.all([invoke(ns, 'openRouter'), invoke(ns, 'openRouter')])
  assert.deepEqual(entry, concurrent)
  assert.deepEqual(entry.workspaces, [{ id: workspace.id, label: workspace.title }])
  const routerId = entry.sessionId
  const blankAgent = ctx.agents.get(routerId)
  assert.notEqual(routerId, blank)
  assert.notEqual(blankAgent.session.header.cwd, cwd)

  const permitted = `SA-REPORT ${workspace.id} -- ${reportRequest}`
  const countBefore = calls.length
  await prompt(routerId, 'quoted-report', `> ${permitted}`)
  await prompt(routerId, 'unknown-workspace', `SA-REPORT unknown -- ${reportRequest}`)
  await prompt(blank, 'legacy-no-new-tickets', permitted)
  assert.equal(calls.length, countBefore)
  blankAgent.followup({ id: 'synthetic-schedule', role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reportRequest }] })
  await blankAgent.whenIdle()
  assert.equal(routeRuns, 0)

  const { sessionId: unregistered } = await create({ cwd: nonWorkspace, agentPreset: ROUTER_PRESET })
  await prompt(unregistered, 'unregistered-report', reportRequest)
  assert.equal(calls.length, countBefore)
  assert.deepEqual(await list(), [])

  const nativeNotices = (session, kind) => session.snapshotEvents().filter(event => event.type === 'user/message'
    && event.surfaceOp === 'append' && event.data.source.kind === 'dsh-superagent-notice' && event.data.source.noticeKind === kind)
  const waitFor = async (check, reason) => {
    for (let i = 0; i < 250; i++) {
      const result = await check()
      if (result) return result
      await delay(10)
    }
    assert.fail(reason)
  }
  const findTicket = async status => {
    const [ticket, extra] = await list()
    assert.equal(extra, undefined)
    if (ticket?.status === 'blocked') assert.fail(ticket.error)
    return ticket?.status === status ? ticket : undefined
  }
  // Simulate an acknowledgement error *after* the native append. Retrying
  // the outbox must verify the same native event rather than append another.
  let questionFlushes = 0
  ctx.on('session/flush', session => {
    if (session === blankAgent.session && nativeNotices(session, 'question').length && ++questionFlushes === 1) {
      throw new Error('fixture lost the first question flush acknowledgement')
    }
  })
  mode = 'route'
  await prompt(routerId, 'direct-report', permitted)
  await prompt(routerId, 'direct-report', permitted) // native request replay; no new Router turn
  assert.equal(routeRuns, 1)
  assert.equal(witnessRuns, 0, 'a malicious model tool call cannot reach another capability')
  const waiting = await waitFor(() => findTicket('waiting'), 'No Worker question')
  assert.equal(waiting.title, '测试报告')
  assert.equal(waiting.objective, reportRequest)
  assert.equal(waiting.workspaceId, workspace.id)
  assert.equal(reportRuns, 1)
  const worker = ctx.agents.get(waiting.workerSessionId)
  assert.equal(worker?.session.header.cwd, cwd)
  assert.equal(waiting.routerSessionId, undefined, 'the public list does not expose Router source binding')
  const routesBeforeAnswer = calls.length
  const question = await waitFor(() => questionFlushes >= 2 && nativeNotices(blankAgent.session, 'question')[0], 'No confirmed Router question notice')
  assert.equal(nativeNotices(blankAgent.session, 'question').length, 1)
  const { revision, id: questionId } = waiting.question
  assert.equal(question.data.source.ticketId, waiting.id)
  assert.equal(question.data.source.questionId, questionId)
  assert.equal(question.data.source.revision, revision)
  assert(question.data.content[0].text.includes(`SA-ANSWER ${waiting.id} ${questionId} ${revision} -- `))
  assert(question.data.content[0].text.includes('请明确统计月份。'))
  assert.equal(nativeNotices(ctx.sessions.get(regular), 'question').length, 0)
  assert.equal(calls.length, routesBeforeAnswer, 'outbox retry/notification never calls a model')

  const { sessionId: other } = await create({ workspaceId: workspace.id, agentPreset: ROUTER_PRESET })
  const command = (id, rev) => `SA-ANSWER ${waiting.id} ${id} ${rev} -- 十一月`
  await prompt(other, 'other-session-reply', command(questionId, revision))
  assert.equal(nativeNotices(ctx.sessions.get(other), 'answer-rejected').length, 0, 'no passive append before a native protected head')
  await prompt(routerId, 'wrong-question', command(questionId.replace(/.$/, questionId.endsWith('0') ? '1' : '0'), revision))
  await prompt(routerId, 'stale-revision', command(questionId, revision + 1))
  await prompt(routerId, 'missing-binding', 'SA-ANSWER 十一月')
  blankAgent.followup({ id: 'synthetic-reply', role: 'user', source: { kind: 'schedule' },
    content: [{ type: 'text', text: command(questionId, revision) }] })
  await blankAgent.whenIdle()
  assert.equal(nativeNotices(blankAgent.session, 'answer-rejected').length, 3)
  assert.equal(calls.length, routesBeforeAnswer, 'rejected and synthetic replies never call a model')
  assert.equal((await findTicket('waiting')).question.id, questionId)
  assert.equal(reportRuns, 1, 'invalid replies do not resume the Worker')

  await prompt(routerId, 'owner-reply', command(questionId, revision))
  await prompt(routerId, 'owner-reply', command(questionId, revision))
  const report = await waitFor(() => findTicket('needs-review'), 'No report after exact owner reply')
  const ready = await waitFor(() => nativeNotices(blankAgent.session, 'report-ready')[0], 'No report-ready notice in originating Router')
  const [receipt] = nativeNotices(blankAgent.session, 'answer-queued')
  assert.equal(receipt.data.source.ticketId, waiting.id)
  assert.equal(receipt.data.source.questionId, questionId)
  assert.equal(receipt.data.source.revision, revision)
  assert.equal(nativeNotices(blankAgent.session, 'answer-queued').length, 1)
  assert.equal(nativeNotices(blankAgent.session, 'report-ready').length, 1)
  assert.equal(ready.data.source.ticketId, waiting.id)
  assert.equal(ready.data.source.revision, report.candidate.revision)
  assert.equal(nativeNotices(ctx.sessions.get(other), 'question').length, 0)
  assert.equal(nativeNotices(ctx.sessions.get(other), 'report-ready').length, 0)
  assert.equal(report.candidate.report, '十一月样本共有三项；没有外部核验。')
  assert.equal(report.workerSessionId, waiting.workerSessionId)
  assert.equal(report.assignmentId, waiting.assignmentId)
  assert.equal(report.epoch, waiting.epoch)
  assert.equal(report.reviews, undefined, 'report-ready never accepts the candidate')
  assert.equal(report.inputs.length, 1)
  assert.equal(report.inputs[0].state, 'responded')
  assert.equal(ctx.agents.get(report.workerSessionId), worker)
  assert.equal(calls.length, routesBeforeAnswer + 1, 'the only extra provider call is the Worker resuming')
  assert.equal(routeRuns, 1, 'the reply does not dispatch a new ticket')
  assert.equal(reportRuns, 2)
  assert.equal(Object.hasOwn(report, 'workspacePath'), false)

  // A cold storage read, not just live events, witnesses the native delivery.
  await ctx.sessions.flush(blankAgent.session)
  await using log = await ctx.sessionPersistence.open(routerId, 'read')
  const stored = (await log.read(0, 512)).events
  for (const outbound of [question, receipt, ready]) {
    assert.equal(stored.filter(event => event.type === 'user/message' && event.data.id === outbound.data.id).length, 1)
  }
  const toolEvents = blankAgent.session.snapshotEvents().filter(e => e.type === 'tool/result')
  const receipts = toolEvents.map(e => e.data.message.content?.[0]?.text).filter(text => text?.startsWith('{"ticketId":'))
  assert.deepEqual(receipts.map(value => JSON.parse(value)), Array(2).fill({ ticketId: report.id, status: 'queued' }))
  assert.equal(toolEvents.filter(e => e.data.message.isError === true || e.data.error).length, 2)
})
