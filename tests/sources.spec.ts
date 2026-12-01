import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Engine, type Assessor, type Executor, type Ticket, type Trigger } from '../src/core/index.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { dshKind } from '../src/sources/dsh.ts'
import { Store } from '../src/app/store.ts'
import { Commands } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { testDeployment } from './fixtures/deployment.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import type { SetupProblem } from '../src/setup.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const probeKind: SourceKind<{ limit: number }> = {
  kind: 'probe',
  title: { zh: '探针', en: 'Probe' },
  description: { zh: '', en: '' },
  schema: z.object({ limit: z.number().default(5) }).strict(),
  fields: [],
  health: ['probe'],
  scope: () => ({ listened: true, observed: false }),
}

function host(overrides: Partial<SourceContextDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sources-'))
  const store = new Store(join(dir, 'db.sqlite'))
  const settings = SettingsSchema.parse({
    eval: { mode: 'auto' },
    sources: { probe: { enabled: true, config: { limit: 9 } } },
  })
  store.saveSettings(settings)
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  const deployment = testDeployment()
  sources.register(dshKind)
  sources.register(probeKind)
  const assessor: Assessor = { request: vi.fn(async () => {}) }
  const executor: Executor = { start: vi.fn(async () => {}), deliver: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const outbox = { send: () => {}, status: () => undefined, withdraw: () => {} }
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources), assessor, executor, outbox })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const receive = vi.fn((trigger: Trigger) => engine.receive(trigger))
  const parts: SourceContextDeps = {
    store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources, deployment,
    ready: Promise.resolve(), configured: () => true, receive, ...overrides,
  }
  const context = sourceContextOf(parts, probeKind)
  const cleanup = () => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
  return { ...parts, ...context, store, contextOf: (kind: { kind: string; health: readonly string[] }) => sourceContextOf(parts, kind), health: board.all, cleanup }
}

const openTicket = (id: string): Ticket => ({
  id, title: id, decisionId: `d-${id}`,
  mandate: { strength: 'explicit', policyVersion: '', basis: { via: 'listed' }, actor: { source: 'dsh', id: 'local' }, scope: '' },
  channels: [], assignments: [], inputs: [], undelivered: [], createdAt: '', updatedAt: '', origin: { triggerId: `source-${id}`, triggerIds: [] },
})

describe('source context', () => {
  it('exposes deployment setup problems only when matching the source kind place', () => {
    const deploymentProblem: SetupProblem = { place: 'deployment', code: 'gitTooOld', values: {}, detail: 'Old git' }
    const h = host({ setupProblem: deploymentProblem })
    expect(h.contextOf(probeKind).problem).toBeUndefined()
    expect(h.contextOf({ kind: 'deployment', health: [] }).problem).toBe(deploymentProblem)
    h.cleanup()
  })

  it('lets a kind report only its own health entries', () => {
    const h = host()
    h.report('probe', { state: 'ready', detail: 'ok' })
    expect(h.health.probe).toEqual({ state: 'ready', detail: 'ok' })
    expect(() => h.report('other', { state: 'error', detail: 'x' })).toThrow('no health entry other')
    h.cleanup()
  })

  it('patches a Thread\'s meta atomically so concurrent updates to other keys stay intact', () => {
    const h = host()
    h.store.threads.save({
      key: 'dsh:s7', ref: { source: 'dsh', id: 's7' }, createdAt: '', subscriptions: [], correlated: [],
      pending: [], meta: { title: 'old', pollError: 'boom' },
    })
    const snapshot = h.store.threads.get('dsh:s7')!
    h.store.threads.save({ ...snapshot, subscriptions: ['t'], meta: { ...snapshot.meta, label: 's7 old' } })
    h.threads.patch('dsh:s7', { title: 'new', pollError: undefined })
    expect(h.store.threads.get('dsh:s7')).toMatchObject({ subscriptions: ['t'], meta: { title: 'new', label: 's7 old' } })
    expect(h.store.threads.get('dsh:s7')!.meta).not.toHaveProperty('pollError')
    h.threads.patch('dsh:s8', { title: 'x' })
    expect(h.store.threads.get('dsh:s8')).toBeUndefined()
    h.cleanup()
  })

  it('reads configuration of enabled instances, deletes undefined state keys, and binds threads onto tickets', () => {
    const h = host()
    expect(h.config('probe')).toEqual({ limit: 9 })
    h.store.saveSettings({ ...h.store.settings(), sources: { ...h.store.settings().sources, probe: { enabled: false, config: {} } } })
    expect(h.config('probe')).toBeUndefined()
    h.state.set('probe-retry', { 1: {} })
    h.state.set('probe-retry', undefined)
    expect(h.store.keys('probe-retry')).toEqual([])
    h.store.tickets.save({ ...openTicket('t1'), execution: { name: 'one', directory: '/w/one', assignment: '' } })
    h.tickets.bindThread('t1', { source: 'dsh', id: 's4' }, true)
    expect(h.store.tickets.get('t1')).toMatchObject({
      follows: [{ thread: 'dsh:s4', own: true }],
      execution: { name: 'one', directory: '/w/one', assignment: '' },
      origin: { triggerId: 'source-t1' },
    })
    h.cleanup()
  })
})
