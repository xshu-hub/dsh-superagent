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
it('reopens the Ticket or Kanban board this tab showed last, and falls back to board for removed routes', () => {
  remember({ route: { page: 'ticket', id: 't1' }, stack: [{ page: 'board' }] })
  expect(initialLocation()).toEqual({ route: { page: 'ticket', id: 't1' }, stack: [{ page: 'board' }] })
  sessionStorage.setItem('dsh-superagent/route', JSON.stringify({ route: { page: 'settings' }, stack: [] }))
  expect(initialLocation()).toEqual({ route: { page: 'board' }, stack: [] })
  sessionStorage.setItem('dsh-superagent/route', JSON.stringify({ route: { page: 'ticket', id: 't2' }, stack: [{ page: 'overview' }, { page: 'board' }] }))
  expect(initialLocation().stack).toEqual([{ page: 'board' }])
  sessionStorage.setItem('dsh-superagent/route', '{')
  expect(initialLocation().route).toEqual({ page: 'board' })
})
it('normalizes valid board and ticket routes (including legacy execution ticket links) and rejects unknown shapes', () => {
  expect(parseRoute({ page: 'board' })).toEqual({ page: 'board' })
  expect(parseRoute({ page: 'ticket', id: 't1' })).toEqual({ page: 'ticket', id: 't1' })
  expect(parseRoute({ page: 'execution', id: 't1' })).toEqual({ page: 'ticket', id: 't1' })
  expect(parseRoute({ page: 'ticket', id: '' })).toBeUndefined()
  expect(parseRoute({ page: 'settings', query: { group: 'policy' } })).toBeUndefined()
  expect([parseRoute('board'), parseRoute(null)]).toEqual([undefined, undefined])
})
