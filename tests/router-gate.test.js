import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRouterRuntime, ROUTER_PRESET, ROUTER_TOOL } from '../src/router/index.js'

const ticketId = 'sa-11111111-1111-4111-8111-111111111111'
const questionId = 'sa-question-22222222-2222-4222-8222-222222222222'
const owner = (rpcId, text, source = {}) => ({ id: `msg-${rpcId}`, role: 'user', source: { kind: 'user', rpcId, ...source }, content: [{ type: 'text', text }] })
const signal = () => new AbortController().signal
const noticeEvents = (agent, kind) => agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.noticeKind === kind)

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sa-router-gate-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const paths = Object.fromEntries(['anchor', 'alpha', 'beta'].map(key => [key, join(dir, key)]))
  await Promise.all(Object.values(paths).map(path => mkdir(path)))
  const registered = new Map(Object.entries(paths).map(([id, path]) => [id, { id, path, title: id, sessionIds: [] }]))
  const agents = new Map()
  const sessions = new Map()
  const events = new Map()
  const archivedSessionIds = []
  const ctx = {
    agentPresets: { composedPreset: scoped => scoped.preset, presetForSession: session => session.selected ?? session.header.agentPreset, async register() { return () => {} } },
    workspaceRegistry: { get: id => registered.get(id), list: () => [...registered.values()], archivedSessionIds },
    sessions: { get: id => sessions.get(id), flush: async () => true },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    on: (event, fn) => events.set(event, fn), effect() {}, logger: { error() {} },
  }
  let stamp
  let binding
  let canonicalId = 'singleton'
  const submissions = []
  const replies = []
  const runtime = createRouterRuntime(ctx, {
    routerIdentity: () => canonicalId, routerAnchor: paths.anchor, routerSealed: () => stamp,
    submit: async (request, transport) => {
      const { workspace, origin } = transport.verify()
      assert.equal(workspace.path, transport.expectedWorkspacePath)
      submissions.push(request)
      binding = { ticketId, workspaceId: workspace.id, workspacePath: workspace.path, routerSessionId: origin.sessionId, routerOrigin: origin }
      return { id: ticketId }
    },
    async answer(request, transport) {
      transport.signal.throwIfAborted()
      const routerSessionId = transport.verify(binding)
      if (!routerSessionId || request.questionId !== questionId || request.questionRevision !== 3) throw new Error('Inexact answer')
      replies.push({ ...request, routerSessionId })
    },
  })
  t.after(() => runtime.dispose())
  await runtime.ready

  function add(id, cwd, options = {}) {
    const log = []
    const listeners = new Map()
    const session = {
      id, header: { id, cwd, createdAt: 1770000000000, isSeeded: false, agentPreset: ROUTER_PRESET, ...options.header },
      inheritedEventCount: options.inheritedEventCount ?? 0,
      get surface() { return { nodes: log.filter(event => event.surfaceOp === 'append').map(event => event.seq) } },
      get seq() { return log.length }, eventAt: seq => log[seq], snapshotEvents: (from, to) => log.slice(from, to),
      append(type, data, intent = {}) { const event = { type, data, seq: log.length, ...intent }; log.push(event); return event },
    }
    const agent = { id, session, status: 'idle', inbox: { nextStep: [] }, listeners, ctx: {
      preset: ROUTER_PRESET,
      tools: { restrict() {}, guard(fn) { agent.guard = fn }, register(tool, { when }) { agent.tool = tool; agent.when = when } },
      systemPrompt: { section() {}, suppressRuntimeContext() {} },
      on: (event, fn) => listeners.set(event, fn),
    } }
    agents.set(id, agent)
    sessions.set(id, session)
    events.get('agent/created')({ agent })
    return agent
  }

  let turn = 0
  async function propose(agent, messages, { witness = true } = {}) {
    const position = { turn: ++turn, step: 1 }
    const requestSignal = signal()
    if (witness) agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: messages })
    agent.session.append('turn/start', { turn })
    for (const message of messages) agent.listeners.get('agent/inbox/claimed')?.({ agent, message, turn })
    const isToolActive = await agent.when?.({ agent, signal: requestSignal }) ?? false
    const decision = await events.get('agent/pre-step')({ agent, messages, signal: requestSignal, ...position }, async () => ({ kind: 'enter', messages }))
    return { isToolActive, decision, async execute(args = { title: 'Test' }) {
      assert.equal(isToolActive, true)
      assert.equal(decision.kind, 'enter')
      const callId = 'model-tool-call'
      agent.session.append('step/start', position)
      if (!agent.session.surface.nodes.length) agent.session.append('system/message', position, { surfaceOp: 'append' })
      for (const message of decision.messages) agent.session.append('user/message', message, { surfaceOp: 'append' })
      agent.session.append('tool/call', { ...position, callId, name: ROUTER_TOOL })
      let concluded = false
      const receipt = await agent.tool.execute(args, { agent, signal: requestSignal, name: ROUTER_TOOL, callId, rootCallId: callId,
        toolSet: { view: () => new Map([[ROUTER_TOOL, agent.tool]]) }, concludeTurn: () => { concluded = true } })
      assert.equal(concluded, true)
      return receipt
    } }
  }
  return { runtime, paths, agents, sessions, registered, archivedSessionIds, add, propose, submissions, replies,
    get binding() { return binding }, bind: value => { binding = value }, seal: value => { stamp = value }, reserve: id => { canonicalId = id } }
}

test('only canonical sealed Router receives an admitted objective, with native raw cross-workspace provenance', async t => {
  const f = await fixture(t)
  const a = f.add('singleton', f.paths.anchor)
  const legacy = f.add('legacy', f.paths.alpha)
  f.registered.get('alpha').sessionIds.push(legacy.id)
  const raw = '  SA-REPORT beta --  Draft the report.\nTwo facts follow.  '
  const command = owner('explicit', raw)

  assert.equal(legacy.tool, undefined)
  assert.deepEqual((await f.propose(legacy, [command])).decision.messages, [])
  assert.equal((await f.propose(a, [command])).isToolActive, false, 'reservation alone cannot dispatch')
  f.seal(a.session.header.createdAt)
  const accepted = await f.propose(a, [command])
  assert.equal(accepted.isToolActive, true)
  const [admitted] = accepted.decision.messages
  assert.deepEqual(admitted.content, [{ type: 'text', text: 'Draft the report.\nTwo facts follow.' }])
  assert.equal(admitted.source.rpcId, 'explicit')
  assert.deepEqual(Object.keys(a.tool.parameters.properties), ['title'])
  await assert.rejects(async () => accepted.execute({ title: 'Chosen', workspaceId: 'alpha' }), /one non-empty report title/)
  const valid = await f.propose(a, [owner('success', raw)])
  assert.deepEqual(await valid.execute(), { ticketId, status: 'queued' })
  assert.equal(f.submissions.length, 1)
  assert.equal(f.submissions[0].workspaceId, 'beta')
  assert.equal(f.submissions[0].objective, 'Draft the report.\nTwo facts follow.')
  const origin = a.session.eventAt(f.binding.routerOrigin.requestSeq)
  assert.equal(origin.type, 'agent/inbox/spliced')
  assert.equal(origin.data.inserted[0].content[0].text, raw)
  assert.equal(f.binding.routerOrigin.messageId, origin.data.inserted[0].id)
  assert.equal(f.binding.workspacePath, f.paths.beta)
  assert.notEqual(f.binding.workspacePath, a.session.header.cwd)
})

test('malformed and non-owner input never reaches the model; stability is rechecked before dispatch', async t => {
  const f = await fixture(t)
  const agent = f.add('singleton', f.paths.anchor)
  f.seal(agent.session.header.createdAt)
  const valid = 'SA-REPORT beta -- Draft a text report.'
  const denied = [owner('plain', 'Draft a text report.'), owner('bad', 'SA-REPORT beta - hi'),
    owner('unknown', 'SA-REPORT missing -- hello'), owner('anchor', 'SA-REPORT anchor -- hello'),
    owner('relay', valid, { kind: 'schedule' }), owner('non-owner', valid, { principal: { kind: 'member' } }),
    owner('notice', valid, { form: 'notice' })]
  const freshRejection = await f.propose(agent, [denied[0]])
  assert.deepEqual(freshRejection.decision.messages, [])
  assert.deepEqual(agent.session.surface.nodes, [], 'no passive guidance before a native system head')
  agent.session.append('system/message', {}, { surfaceOp: 'append' })
  for (const input of denied) {
    const proposal = await f.propose(agent, [input])
    assert.equal(proposal.isToolActive, false)
    assert.deepEqual(proposal.decision.messages, [])
  }
  assert.equal(noticeEvents(agent, 'report-rejected').length, 4, 'only native owner receives passive syntax guidance')
  await f.propose(agent, [denied[0]])
  assert.equal(noticeEvents(agent, 'report-rejected').length, 4, 'same request does not repeat guidance')
  assert.equal((await f.propose(agent, [owner('unwitnessed', valid)], { witness: false })).isToolActive, false)
  assert.equal((await f.propose(agent, [owner('batch-a', valid), owner('batch-b', valid)])).isToolActive, false)
  const accepted = await f.propose(agent, [owner('moves', valid)])
  f.registered.set('beta', { id: 'beta', path: f.paths.alpha })
  await assert.rejects(accepted.execute(), /canonical SuperAgent Router/)
  f.archivedSessionIds.push(agent.id)
  const archived = await f.propose(agent, [owner('archived', valid)])
  assert.equal(archived.isToolActive, false)
  assert.equal(archived.decision.kind, 'reject')
  assert.equal(f.submissions.length, 0)
})

test('notices and exact replies use the ticket binding, separately from Router anchor and legacy membership', async t => {
  const f = await fixture(t)
  const agent = f.add('singleton', f.paths.anchor)
  const legacy = f.add('old-router', f.paths.alpha)
  f.registered.get('alpha').sessionIds.push(legacy.id)
  f.seal(agent.session.header.createdAt)
  await (await f.propose(agent, [owner('new-report', 'SA-REPORT beta -- Draft the report.')])).execute()
  const canonicalBinding = f.binding
  const notice = { id: 'stable-notice', routerSessionId: agent.id, ticketId, revision: 3, noticeKind: 'question', questionId, text: 'Which month?' }
  assert.equal(await f.runtime.deliverNotice(notice, { ...f.binding, workspaceId: 'alpha', workspacePath: f.paths.alpha }, signal()), false)
  assert.equal(await f.runtime.deliverNotice({ ...notice, routerSessionId: legacy.id }, f.binding, signal()), false)
  assert.equal(await f.runtime.deliverNotice(notice, f.binding, signal()), true)
  assert.equal(await f.runtime.deliverNotice(notice, f.binding, signal()), true)
  assert.equal(noticeEvents(agent, 'question').length, 1)
  const answerText = revision => `SA-ANSWER ${ticketId} ${questionId} ${revision} -- November`
  assert.deepEqual((await f.propose(legacy, [owner('foreign-answer', answerText(3))])).decision.messages, [])
  assert.deepEqual(legacy.session.surface.nodes, [], 'wrong replies do not initialize a fresh legacy surface')
  assert.deepEqual((await f.propose(agent, [owner('stale-answer', answerText(4))])).decision.messages, [])
  assert.equal(f.replies.length, 0)
  assert.deepEqual((await f.propose(agent, [owner('answer', answerText(3))])).decision.messages, [])
  assert.equal(f.replies.length, 1)
  assert.equal(f.replies[0].routerSessionId, agent.id)
  f.registered.delete('beta')
  await f.propose(agent, [owner('deleted-workspace-answer', answerText(3))])
  assert.equal(f.replies.length, 1)

  legacy.session.append('system/message', {}, { surfaceOp: 'append' })
  const oldOrigin = legacy.session.append('user/message', owner('old-report', 'Draft a report from two facts.'), { surfaceOp: 'append' })
  f.bind({ ...canonicalBinding, workspaceId: 'alpha', workspacePath: f.paths.alpha, routerSessionId: legacy.id,
    routerOrigin: { sessionId: legacy.id, createdAt: legacy.session.header.createdAt, requestSeq: oldOrigin.seq, messageId: oldOrigin.data.id } })
  assert.equal(await f.runtime.deliverNotice({ ...notice, id: 'legacy-notice', routerSessionId: legacy.id }, f.binding, signal()), true)
  const legacyAnswer = await f.propose(legacy, [owner('legacy-answer', answerText(3))])
  assert.equal(legacyAnswer.isToolActive, false)
  assert.deepEqual(legacyAnswer.decision.messages, [])
  assert.equal(f.replies[1]?.routerSessionId, legacy.id)
  assert.equal(noticeEvents(legacy, 'answer-queued').length, 1)
})
