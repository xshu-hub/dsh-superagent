import assert from 'node:assert/strict'
import test from 'node:test'
import { createActivity, projectNative } from '../../src/activity.js'

const header = id => ({ id, isSeeded: false, agentPreset: id === 'router' ? 'standard' : 'superagent-worker' })
const log = (...rows) => rows.map(([type, data], seq) => ({ type, data, seq, time: 1760000000000 + seq }))
const notice = (ticketId, noticeKind) => ({ id: `notice-${ticketId}-${noticeKind}`, source: { kind: 'dsh-superagent-notice', ticketId, noticeKind }, content: [{ type: 'text', text: 'private question' }] })
const result = (ticketId, isError) => ({ turn: 1, message: { isError, toolCallId: 'c', content: [{ type: 'text', text: JSON.stringify({ ticketId, status: 'queued' }) }] } })
const events = log(['turn/start', { turn: 0 }], ['turn/end', { turn: 0, reason: { kind: 'completed' } }],
  ['agent-preset/selected', { agentPreset: 'superagent-router' }], ['turn/start', { turn: 1 }],
  ['tool/call', { turn: 1, callId: 'c', name: 'superagent_create_report_ticket', arguments: 'private request' }],
  ['tool/result', result('t')], ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
  ['user/message', notice('t', 'question')], ['agent/inbox/spliced', { inserted: [notice('t', 'question'), notice('other', 'report-ready')] }],
  ['user/message', notice('t', 'answer-queued')], ['user/message', notice('t', 'report-ready')])

const ticket = { id: 't', title: 'Report', routerSessionId: 'router', workerSessionId: 'worker', status: 'waiting', updatedAt: new Date(1760000001000).toISOString() }

function context({ router = events, worker, cold = false, status = 'running' } = {}) {
  const handles = []
  const data = { router, ...(worker ? { worker } : {}) }
  const stat = id => ({ header: header(id), eventCount: data[id]?.length })
  const active = new Map(cold ? [] : Object.entries(data).map(([id, records]) => [id, {
    id, header: header(id), seq: records.length, inheritedEventCount: 0, snapshotEvents: (start, end) => records.slice(start, end),
  }]))
  const ctx = { sessions: { get: id => active.get(id), list: () => [...active.values()] },
    agentPresets: { presetForSession: s => s.id === 'router' ? 'superagent-router' : 'superagent-worker' },
    agents: { get: id => ({ session: active.get(id), status }) }, sessionPersistence: {
      stat: async id => data[id] && stat(id),
      open: async (id, access) => {
        handles.push([id, access])
        return { id, access, header: header(id), inheritedEventCount: 0,
          read: async (start, count) => ({ events: data[id].slice(start, start + count) }), close: async () => {} }
      },
    } }
  return { ctx, handles }
}

test('native trace correlates only the exact dispatch receipt and deduplicates verified notices', () => {
  const trace = projectNative({ id: 'router', role: 'router', header: header('router'), events, live: true }, new Set(['t']))
  assert.equal(trace.turns.length, 1)
  assert.equal(trace.turns[0].ticketId, 't')
  assert.deepEqual(trace.turns[0].points.map(x => x.kind), ['turn-started', 'dispatch-requested', 'dispatch-confirmed', 'turn-completed'])
  assert.deepEqual(trace.notices.flatMap(x => x.points.map(p => p.kind)), ['question-notified', 'reply-confirmed', 'report-notified'])
  assert.doesNotMatch(JSON.stringify(trace), /private/)
})

test('running requires a live session and an open turn; a missing newer execution does not show live', async () => {
  const worker = log(['turn/start', { turn: 1 }])
  const { ctx } = context({ worker })
  assert.equal((await createActivity(ctx, () => [ticket])()).streams[0].roles.worker, 'unknown')
  assert.equal((await createActivity(ctx, () => [{ ...ticket, status: 'running' }])()).streams[0].roles.worker, 'running')
  const idle = context({ status: 'idle', worker })
  assert.equal((await createActivity(idle.ctx, () => [{ ...ticket, status: 'running' }])()).streams[0].roles.worker, 'unknown')
  const cold = context({ cold: true, worker })
  const trace = (await createActivity(cold.ctx, () => [{ ...ticket, status: 'running' }])()).streams[0]
  assert.equal(trace.roles.worker, 'unknown')
  assert.equal(trace.roles.router, 'idle')
  assert.deepEqual(cold.handles.sort(), [['router', 'read'], ['worker', 'read']])
})

test('same-millisecond limits retain later Session sequence numbers', async () => {
  const worker = log(...Array.from({ length: 100 }, (_, turn) => [
    ['turn/start', { turn }], ['turn/end', { turn, reason: { kind: 'completed' } }],
  ]).flat()).map(event => ({ ...event, time: 1760000000000 }))
  const { ctx } = context({ router: [], worker })
  const result = await createActivity(ctx, () => [ticket])()
  assert.equal(result.limited, true)
  assert.equal(result.streams[0].events.length, 32)
  assert.equal(result.streams[0].events[0].kind, 'turn-completed')
  assert(result.streams[0].events[0].id.endsWith(':0000000000000199'))
})

test('a live Router can be observed before dispatch while another ticket remains untouched', async () => {
  const router = events.slice(0, 4)
  const { ctx } = context({ router })
  const { streams } = await createActivity(ctx, () => [ticket])()
  const active = streams.find(x => !x.ticketId)
  const existing = streams.find(x => x.ticketId)
  assert.equal(active.roles.router, 'running')
  assert.equal(existing, undefined, 'a missing trace is not synthesized from a ticket')
  assert.equal(active.updatedAt, active.events[0].at)
  assert(!JSON.stringify(active).includes('router:router'))
})
