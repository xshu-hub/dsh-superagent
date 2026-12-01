/** Notice deduplication on the Runtime effect queue. */
import { afterEach, expect, it, vi } from 'vitest'
import { startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })
const text = (message: unknown) => JSON.parse((message as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>
const notices = (host: Host) => host.agents.get(host.routerId)!.inject.mock.calls.map(([message]) => text(message))

it('keeps only the latest notice per key while the target Router Session cannot take one', async () => {
  h = await startRuntime()
  const inject = h.agents.get(h.routerId)!.inject
  inject.mockImplementation(() => { throw new Error('session busy') })
  h.runtime.sessions.notify(h.routerId, 'state-change', { step: 1 }, 'Step 1')
  h.runtime.sessions.notify(h.routerId, 'state-change', { step: 2 }, 'Step 2')
  expect(h.runtime.effects.pending('notice', `${h.routerId}:state-change`)).toBe(true)
  inject.mockReset()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 })
  try { await h.runtime.pump(); await h.runtime.idle() } finally { vi.useRealTimers() }
  expect(notices(h)).toEqual([{ step: 2 }])
})
