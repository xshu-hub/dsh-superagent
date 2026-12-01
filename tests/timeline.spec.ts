/** Thread trigger ordering, neighbour lookup, and timestamp normalization. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { Engine, type Trigger } from '../src/core/index.ts'
import { Store } from '../src/app/store.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { SourceRegistry } from '../src/sources/registry.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-timeline-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) })

const chatKind: SourceKind = {
  kind: 'chat', title: { zh: 'Chat', en: 'Chat' }, description: { zh: '', en: '' },
  schema: z.object({}), fields: [], health: ['chat'],
}
const sources = new SourceRegistry(() => SettingsSchema.parse({}))
sources.register(chatKind)
const engine = () => new Engine({
  repo: store, scope: sources, policy: () => settingsPolicy(SettingsSchema.parse({}), sources),
  assessor: { request: () => {} }, executor: { start: async () => {}, deliver: async () => {}, stop: async () => {} },
  outbox: { send: () => {}, status: () => undefined, withdraw: () => {} },
})
const comment = (id: string, at: string): Trigger => ({
  id, source: 'chat', threads: [{ source: 'chat', id: '7' }], actor: { source: 'chat', id: 'alice' },
  human: true, at, text: `comment ${id}`, meta: {},
})

it('pages a thread by time and then id, so Triggers of the same second page deterministically without skipping', () => {
  for (const item of [comment('a', '2026-10-01T00:00:00.000Z'), comment('b', '2026-10-01T00:00:01.000Z'), comment('c', '2026-10-01T00:00:01.000Z')]) {
    store.triggers.save(item)
  }
  const first = store.read.threadTriggers('chat:7', 1)
  expect(first.map(item => item.id)).toEqual(['c'])
  const second = store.read.threadTriggers('chat:7', 1, { at: first[0]!.at, id: first[0]!.id })
  expect(second.map(item => item.id)).toEqual(['b'])
  const third = store.read.threadTriggers('chat:7', 1, { at: second[0]!.at, id: second[0]!.id })
  expect(third.map(item => item.id)).toEqual(['a'])
  // Timestamp cursor with empty id pages strictly before that timestamp.
  expect(store.read.threadTriggers('chat:7', 5, { at: '2026-10-01T00:00:01.000Z', id: '' }).map(item => item.id)).toEqual(['a'])
})

it('normalizes mixed whole-second and millisecond timestamps on Engine.receive so ordering is chronological', () => {
  const taking = engine()
  for (const item of [comment('old', '2026-10-01T00:00:00Z'), comment('new', '2026-10-01T00:00:00.500Z'), comment('newest', '2026-10-01T00:00:01Z')]) {
    taking.receive(item)
  }
  expect(store.read.threadTriggers('chat:7', 10).map(item => item.id)).toEqual(['old', 'new', 'newest'])
})

it('finds the Triggers before and after one among Triggers of the same time', () => {
  for (const item of [comment('a', '2026-10-01T00:00:01.000Z'), comment('b', '2026-10-01T00:00:01.000Z'), comment('c', '2026-10-01T00:00:01.000Z')]) {
    store.triggers.save(item)
  }
  const around = store.read.neighbours('chat:7', '2026-10-01T00:00:01.000Z', 'b')
  expect([around.before?.id, around.after?.id]).toEqual(['a', 'c'])
})

it('stores every received Trigger\'s time in canonical UTC millisecond ISO form', () => {
  engine().receive(comment('raw', '2026-10-01T08:00:00+08:00'))
  expect(store.triggers.get('raw')?.at).toBe('2026-10-01T00:00:00.000Z')
  expect(store.read.threadTriggers('chat:7').map(item => item.at)).toEqual(['2026-10-01T00:00:00.000Z'])
})
