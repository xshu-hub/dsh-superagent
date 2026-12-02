// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { openKnownSession } from '../src/navigation.ts'
import { initialLocation, parseRoute, remember } from '../src/client/route.ts'

const id = 'router-test' as SessionId
function fixture(ready = false) {
  const pending = Promise.withResolvers<void>()
  const state = { phase: ready ? 'ready' : 'pending', byId: ready ? { [id]: {} } : {} as Record<string, object> }
  const refresh = vi.fn(async () => { await pending.promise })
  // Navigation reads only catalog readiness and membership, not summary fields.
  const sessions = { list: { getSnapshot: () => state }, refresh } as unknown as Pick<ISessions, 'list' | 'refresh'>
  return { sessions, pending, state, refresh }
}
it('waits for initial catalog hydration before opening the linked Session', async () => {
  const { sessions, pending, state } = fixture(); const open = vi.fn()
  const navigation = openKnownSession(sessions, id, open, new AbortController().signal)
  expect(open).not.toHaveBeenCalled()
  state.phase = 'ready'; state.byId[id] = {}; pending.resolve()
  await expect(navigation).resolves.toBe(true)
  expect(open).toHaveBeenCalledExactlyOnceWith(id)
})
it('opens known Sessions without another network refresh', async () => {
  const { sessions, refresh } = fixture(true); const open = vi.fn()
  await expect(openKnownSession(sessions, id, open, new AbortController().signal)).resolves.toBe(true)
  expect(open).toHaveBeenCalledExactlyOnceWith(id); expect(refresh).not.toHaveBeenCalled()
})
it('reports unavailable targets without calling the throwing Session selector', async () => {
  const { sessions, pending, state } = fixture(); const open = vi.fn()
  const navigation = openKnownSession(sessions, id, open, new AbortController().signal)
  state.phase = 'ready'; pending.resolve()
  await expect(navigation).rejects.toMatchObject({ code: 'not-listed' })
  expect(open).not.toHaveBeenCalled()
})
it('does not navigate after the panel unmounts or a newer request supersedes it', async () => {
  const { sessions, pending, state } = fixture(); const open = vi.fn(); const controller = new AbortController()
  const navigation = openKnownSession(sessions, id, open, controller.signal)
  controller.abort(); state.phase = 'ready'; state.byId[id] = {}; pending.resolve()
  await expect(navigation).resolves.toBe(false); expect(open).not.toHaveBeenCalled()
})
it('reopens the primary Tab this view showed last, and falls back to board for removed routes', () => {
  remember({ route: { page: 'project' }, stack: [{ page: 'board' }] })
  expect(initialLocation()).toEqual({ route: { page: 'project' }, stack: [{ page: 'board' }] })
  sessionStorage.setItem('dsh-superagent/route', JSON.stringify({ route: { page: 'settings' }, stack: [] }))
  expect(initialLocation()).toEqual({ route: { page: 'board' }, stack: [] })
  sessionStorage.setItem('dsh-superagent/route', JSON.stringify({ route: { page: 'personal' }, stack: [{ page: 'overview' }, { page: 'board' }] }))
  expect(initialLocation().stack).toEqual([{ page: 'board' }])
  sessionStorage.setItem('dsh-superagent/route', '{')
  expect(initialLocation().route).toEqual({ page: 'board' })
})
it('normalizes valid 3-Tab routes (including legacy memory links) and rejects removed or unknown shapes', () => {
  expect(parseRoute({ page: 'board' })).toEqual({ page: 'board' })
  expect(parseRoute({ page: 'project' })).toEqual({ page: 'project' })
  expect(parseRoute({ page: 'personal' })).toEqual({ page: 'personal' })
  expect(parseRoute({ page: 'memory' })).toEqual({ page: 'project' })
  expect(parseRoute({ page: 'ticket', id: 't1' })).toBeUndefined()
  expect(parseRoute({ page: 'settings', query: { group: 'policy' } })).toBeUndefined()
  expect([parseRoute('board'), parseRoute(null)]).toEqual([undefined, undefined])
})
