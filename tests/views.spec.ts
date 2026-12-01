import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Store } from '../src/app/store.ts'
import { SettingsSchema } from '../src/policy.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { dshKind } from '../src/sources/dsh.ts'
import { snapshot, threadSummary, ticketLine, ticketSummary } from '../src/app/views/records.ts'
import { basisFacts, evalsHealth, ticketDetail, ticketList, ticketSearch } from '../src/app/views/tickets.ts'
import { markdown, plain } from '../src/app/views/text.ts'
import { followupOwners, type ChannelRef } from '../src/core/index.ts'

const boardKind: SourceKind = {
  kind: 'board',
  title: { zh: 'Board', en: 'Board' },
  description: { zh: '', en: '' },
  schema: z.object({}),
  fields: [],
  health: ['board'],
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string(), name: z.string().optional() })).default([]) }),
    fields: [],
    explicit: { zh: '提及', en: 'Mention' },
    unnamed: { person: { zh: '成员', en: 'Member' }, bot: { zh: '机器人', en: 'Bot' } },
  },
}

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-views-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) })

const links = (_channel: ChannelRef) => ({ url: '', label: { zh: 'Board', en: 'Board' } })

function views() {
  store.saveSettings(SettingsSchema.parse({
    policy: {
      sources: {
        dsh: { allowed: [{ id: 'local', name: 'Local' }] },
        board: { allowed: [{ id: 'u_alice', name: 'Alice' }], bots: [{ id: 'bot_review', name: '评审机器人' }] },
      },
      rules: [{ id: 'copy', name: 'Copy fixes', enabled: true, instruction: 'Fix copy' }],
    },
  }))
  const sources = new SourceRegistry(() => store.settings())
  sources.register(dshKind)
  sources.register(boardKind)
  return { store, sources, links }
}

const at = '2026-09-22T00:00:00.000Z'
const live = (id: string) => store.tickets.save({
  id, title: id, decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
  mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'listed' }, actor: { source: 'dsh', id: 'local' }, scope: '' },
  origin: { triggerId: 'e0', triggerIds: ['e0'] }, assignments: [], inputs: [],
})

it('names each sender as the Policy lists it, or falls back to source unnamed labels and rule names', () => {
  const view = snapshot(views())
  expect([
    view.actor({ source: 'board', id: 'U_ALICE' }),
    view.actor({ source: 'dsh', id: 'local' }),
    view.actor({ source: 'board', id: 'u_bob' }),
    view.actor({ source: 'board', id: 'bot_unknown' }, false),
    view.actor({ source: 'board', id: '' }),
  ]).toEqual([
    { source: 'board', id: 'U_ALICE', name: { zh: 'Alice', en: 'Alice' } },
    { source: 'dsh', id: 'local', name: { zh: 'Local', en: 'Local' } },
    { source: 'board', id: 'u_bob', name: { zh: '成员', en: 'Member' } },
    { source: 'board', id: 'bot_unknown', name: { zh: '机器人', en: 'Bot' } },
    { source: 'board', id: '' },
  ])
  expect(view.actor({ source: 'board', id: 'bot_review' }, false).name).toEqual({ zh: '评审机器人', en: '评审机器人' })
  expect(basisFacts({ via: 'bot', sender: '评审机器人', addressed: 'mention', observation: { mode: 'auto' } }, view.rule).facts)
    .toEqual([{ name: 'sender', value: '评审机器人' }, { name: 'bot' }, { name: 'addressed', value: 'mention' }, { name: 'mode', value: 'auto' }])
  expect(view.rule('copy')).toEqual({ id: 'copy', name: 'Copy fixes' })
  expect(view.rule('gone')).toEqual({ id: 'gone', name: 'gone' })
})

it('projects Ticket stage, routerSessionId, search results, and evalsHealth accurately', () => {
  const host = views()
  store.triggers.save({
    id: 'e1', source: 'dsh', threads: [{ source: 'dsh', id: 'router-abc' }],
    actor: { source: 'dsh', id: 'local' }, human: true, at, text: 'Fix login crash', meta: { sessionId: 'router-abc' },
  })
  const blocked = { state: 'blocked' as const, summary: 'Needs the design file', at: '2026-09-22T00:01:00Z' }
  const ticket = {
    id: 't1', title: 'Fix login crash', decisionId: 'd', channels: [], undelivered: [], createdAt: at, updatedAt: at,
    mandate: { strength: 'explicit' as const, policyVersion: 'v', basis: { via: 'listed' as const }, actor: { source: 'dsh', id: 'local' }, scope: '' },
    origin: { triggerId: 'e1', triggerIds: ['e1'] },
    assignments: [{ id: 'a1', state: 'running' as const, createdAt: at, startedAt: at, report: blocked }],
    inputs: [] as { id: string; kind: 'trigger'; triggerId: string; at: string; human?: true }[],
  }
  store.tickets.save(ticket)
  const row = ticketSummary(store.tickets.get('t1')!, { routerSessionId: 'router-abc' })
  expect(row).toMatchObject({
    stage: 'person',
    action: 'blocked',
    lane: 'blocked',
    displayStatus: 'blocked',
    activity: { state: 'blocked', spinning: false },
    routerSessionId: 'router-abc',
    note: { text: 'Needs the design file', error: false },
  })
  expect(ticketLine(snapshot(host), store.tickets.get('t1')!).routerSessionId).toBe('router-abc')
  expect(ticketDetail(host, 't1')!.assignments[0]).toMatchObject({ turnEndedAt: blocked.at })
  expect(ticketDetail(host, 't1')!.timeline.map(item => item.kind)).toEqual(['origin', 'assignment', 'report'])

  expect(ticketList(host, 'blocked', 0, 20).items.map(item => item.id)).toEqual(['t1'])
  expect(ticketList(host, 'person', 0, 20).items.map(item => item.id)).toEqual(['t1'])
  expect(ticketSearch(host, 'SA-1').tickets.map(item => item.id)).toEqual(['t1'])
  expect(ticketSearch(host, 'router-abc').tickets.map(item => item.id)).toEqual(['t1'])
  expect(ticketSearch(host, 'design file').tickets.map(item => item.id)).toEqual(['t1'])

  store.tickets.save({ ...ticket, inputs: [{ id: 'i1', kind: 'trigger', triggerId: 'e2', at: '2026-09-22T00:02:00Z', human: true }] })
  const answered = ticketSummary(store.tickets.get('t1')!)
  expect(answered).toMatchObject({ stage: 'working', lane: 'in_progress', displayStatus: 'working', activity: { spinning: true } })
  expect(answered).not.toHaveProperty('note')
  expect(ticketDetail(host, 't1')!.assignments[0]).not.toHaveProperty('turnEndedAt')

  expect(evalsHealth(store).state).toBe('ready')
  store.threads.save({
    key: 'dsh:router-abc', ref: { source: 'dsh', id: 'router-abc' }, createdAt: at,
    subscriptions: [], correlated: [], pending: [], meta: {},
  })
  store.decisions.save({
    id: 'du', evalId: 'eu', threadKey: 'dsh:router-abc', triggerIds: ['e1'], policyVersion: 'v',
    at: new Date().toISOString(), kind: 'unavailable', reason: [{ code: 'timeout' }], strength: 'explicit',
  })
  expect(evalsHealth(store).state).toBe('error')
})

it('does not show a follow-up that reached a ticket as waiting for an Eval unless explicitly requeued', () => {
  const host = views()
  live('t1')
  store.triggers.save({ id: 'f1', source: 'dsh', threads: [{ source: 'dsh', id: 's1' }], actor: { source: 'dsh', id: 'local' }, human: true, at, text: 'f1', meta: {} })
  store.triggers.saveDisposition('f1', { fanout: ['t1'], at })
  store.triggers.save({ id: 'f2', source: 'dsh', threads: [{ source: 'dsh', id: 's1' }], actor: { source: 'dsh', id: 'local' }, human: true, at, text: 'f2', meta: {} })
  store.triggers.saveDisposition('f2', { fanout: ['t1'], requeued: true, handbacks: [{ ticketId: 't1', reason: 'Asks for a new feature', at }], at })
  store.threads.save({ key: 'dsh:s1', ref: { source: 'dsh', id: 's1' }, createdAt: at, subscriptions: ['t1'], correlated: [], pending: ['f1'], meta: {} })

  expect(threadSummary(snapshot(host), store.threads.get('dsh:s1')!)).toMatchObject({ stage: 'subscribed', pending: 0 })
  store.threads.save({ ...store.threads.get('dsh:s1')!, pending: ['f1', 'f2'] })
  expect(threadSummary(snapshot(host), store.threads.get('dsh:s1')!)).toMatchObject({ stage: 'queued', pending: 1 })

  const records = { tickets: { get: vi.fn() }, threads: { get: vi.fn() }, triggers: store.triggers }
  expect(followupOwners(store.triggers.get('f2')!, records)).toEqual([])
  expect([records.tickets.get, records.threads.get].map(read => read.mock.calls.length)).toEqual([0, 0])
})

it('sends text without HTML, entity-encoded tags included, and with images named', () => {
  const text = '<div>Hello <b>there</b></div> &lt;script&gt;alert(1)&lt;/script&gt; <!-- note --> ![shot](https://x/y.png) [Image: diagram]'
  expect(plain(text)).toBe('Hello there alert(1) [image] [image]')
  expect(markdown(`**Fix** ${text}\n\n- one`)).toBe('**Fix** Hello there alert(1)  [image] [image]\n\n- one')
  expect(plain('[the docs](https://example.com) and `code` &amp; more')).toBe('the docs and code & more')
})
