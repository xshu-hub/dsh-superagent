// @vitest-environment jsdom
import { act, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, caller, usePoll } from '../src/client/api.ts'
import { apply } from '../src/client/index.tsx'
import { zh } from '../src/client/locales.ts'
import { MemoryPanel } from '../src/client/memory-panel.tsx'
import { ticketDetail, ticketSummary } from './fixtures/panel-server.ts'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Entry = { options: { name: string; id?: string; key?: string; order?: number; locale?: string; label?: () => string }; component: ComponentType<Record<string, unknown>> }
const t = ((key: keyof typeof zh, params?: Record<string, unknown>) => {
  const template = zh[key] ?? key
  return params ? template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match) : template
}) as never

function fixture(listed: string[]) {
  const entries: Entry[] = []
  const dictionaries: Record<string, unknown> = {}
  const ctx = {
    slots: { inject: (_name: string, register: () => void) => register(), register: (options: Entry['options'], component: Entry['component']) => { entries.push({ options, component }); return () => {} } },
    locale: { register: (ns: string, value: unknown) => { dictionaries[ns] = value; return () => {} }, bind: () => t },
    effect: (effect: () => unknown) => { effect() },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: Object.fromEntries(listed.map(id => [id, {}])) }) }, refresh: vi.fn(async () => {}) },
    uiWorkspace: { openSession: vi.fn() },
  }
  apply(ctx as never)
  const entry = (name: string) => entries.find(item => item.options.name === name)!
  return { ctx, entries, dictionaries, main: entry('main'), nav: entry('sidebar.panellist') }
}

async function render(entry: Entry, props: Record<string, unknown>) {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(<entry.component
    useWorkspaces={(select: (input: unknown) => unknown) => select({ items: [] })}
    useSessions={(select: (input: unknown) => unknown) => select({ byId: {} })} {...props} />) })
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return { container, dispose: () => { act(() => { root.unmount() }); container.remove() } }
}

async function openRouterThroughPeek(container: HTMLElement) {
  const peekCard = [...container.querySelectorAll<HTMLElement>('[role="button"], button')]
    .find(item => item.getAttribute('aria-label') === zh.peekTicket.replace('{title}', '修复回归'))!
  await act(async () => { peekCard.click() })
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const routerButton = [...container.querySelectorAll('button')].find(item => item.textContent === zh.openRouterChat)!
  await act(async () => { routerButton.click() })
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

const serve = () => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const address = new URL(url, 'http://127.0.0.1')
  const path = address.pathname.replace('/orchestrator/api/', '')
  if (path === 'state') {
    return Response.json({
      setup: { problem: null },
      counts: { todo: 0, inProgress: 1, inReview: 0, blocked: 0, done: 0, activeAgents: 1, backgroundTasks: 0 },
      health: {},
    })
  }
  if (path === 'tickets') {
    const state = address.searchParams.get('state')
    const items = state === 'ended' ? [] : [ticketSummary()]
    return Response.json({ items, total: items.length, next_offset: null })
  }
  if (path.startsWith('tickets/')) return Response.json(ticketDetail())
  return Response.json({ error: 'unavailable' }, { status: 503 })
}))

beforeEach(() => { sessionStorage.clear() })
afterEach(() => { vi.unstubAllGlobals() })

it('keeps the two memory scopes separate and sends only a confirmed, versioned forget', async () => {
  let removed = false
  const submitted: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      submitted.push(JSON.parse(String(init.body))); removed = true
      return Response.json({ updated: true })
    }
    const rule = { dimension: 'report_style', condition: 'review', version: 4, basis: 'explicit', effective: true, sources: [] }
    return Response.json({ project: '/projects/pay', entries: [{ ...rule, scope: 'personal', value: 'Personal rule' },
      ...removed ? [] : [{ ...rule, scope: 'project', value: 'Project rule' }]] })
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent?.startsWith(label))
    expect(button).toBeTruthy()
    await act(async () => button!.click())
  }
  try {
    await act(async () => root.render(<MemoryPanel workspaceId="pay" language="en" onBack={() => {}} openSession={async () => {}} />))
    expect(container.querySelector('article')?.textContent).toContain('Personal rule')
    await click('Current Project')
    expect(container.querySelector('article')?.textContent).toContain('Project rule')
    await click('Forget'); await click('Keep')
    expect(submitted).toEqual([])
    await click('Forget'); await click('Forget memory')
    expect(submitted).toEqual([{ workspaceId: 'pay', scope: 'project', dimension: 'report_style', condition: 'review', version: 4, operation: 'forget' }])
    expect(container.querySelector('article')).toBeNull()
    await click('Personal Profile')
    expect(container.querySelector('article')?.textContent).toContain('Personal rule')
  } finally { act(() => root.unmount()); container.remove() }
})

it('shows the selected memory and its original evidence together and searches only the active scope', async () => {
  const entries = ['First', 'Second'].map((value, index) => ({
    scope: 'project', value, dimension: 'report_style', condition: 'condition-' + index, basis: 'explicit', version: 1,
    sources: [{ session: 'router-a', message: value, day: '2026-12-01' }],
  }))
  vi.stubGlobal('fetch', async (url: string) => {
    const message = new URL(url, 'http://localhost').searchParams.get('message')
    return Response.json(message ? { excerpt: message + ' original', options: '' } : { project: '/pay', entries })
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<MemoryPanel workspaceId="pay" initialScope="project" language="en" onBack={() => {}} openSession={async () => {}} />))
    const records = () => [...container.querySelectorAll('article')]
    expect(records().map(card => card.querySelector('.mp-value')?.textContent).sort()).toEqual(['First', 'Second'])
    const toggle = async (value: string) => act(async () => {
      const record = records().find(card => card.querySelector('.mp-value')?.textContent === value)!
      record.querySelector<HTMLButtonElement>('button[aria-controls]')!.click()
    })
    await toggle('First')
    expect(container.querySelector('blockquote')?.textContent).toContain('First original')
    await toggle('First')
    expect(container.querySelector('blockquote')).toBeNull()
    await toggle('Second')
    expect(container.querySelector('blockquote')?.textContent).toContain('Second original')
    const input = container.querySelector<HTMLInputElement>('input[type=search]')!
    const search = async (term: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await search('first')
    expect(records()).toHaveLength(1)
    expect(records()[0]?.textContent).toContain('First')
    await search('missing')
    expect(container.querySelector('article')).toBeNull()
    expect(container.textContent).toContain('No memories match your current filters')
    await search('')
    expect(records()).toHaveLength(2)
  } finally { act(() => root.unmount()); container.remove() }
})

it.each(['correct', 'forget'] as const)('keeps the reviewed version for a pending %s through refresh', async operation => {
  let version = 4
  const sent: number[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      sent.push(JSON.parse(String(init.body)).version)
      return Response.json({ error: 'Memory changed' }, { status: 409 })
    }
    return Response.json({ project: '/pay', entries: [{ scope: 'personal', dimension: 'report_style',
      condition: 'default', value: version === 4 ? 'Reviewed' : 'Newer', version, effective: true, basis: 'explicit', sources: [] }] })
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent === text)
  try {
    await act(async () => root.render(<MemoryPanel workspaceId="pay" language="en" onBack={() => {}} openSession={async () => {}} />))
    await act(async () => button(operation === 'correct' ? 'Correct' : 'Forget')!.click())
    if (operation === 'correct') {
      const input = container.querySelector('textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'My draft')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    version = 5
    await act(async () => button('Refresh')!.click())
    const confirm = button(operation === 'correct' ? 'Save rule' : 'Forget memory')
    if (confirm && !confirm.disabled) await act(async () => confirm.click())
    expect(sent).not.toContain(5)
  } finally { act(() => root.unmount()); container.remove() }
})

it('registers only the localized main Kanban panel and sidebar entry, with no settings or plugin config form', () => {
  const { entries, dictionaries, main, nav } = fixture([])
  expect(entries.map(entry => entry.options.name)).toEqual(['main', 'sidebar.panellist'])
  expect(Object.keys(dictionaries)).toEqual(['dshSuperagent'])
  expect(main.options).toMatchObject({ key: 'dsh-superagent', locale: 'dshSuperagent' })
  expect(nav.options).toMatchObject({ id: 'dsh-superagent', order: 10, locale: 'dshSuperagent' })
  expect(nav.options.label?.()).toBe('Superagent')
})

it('opens a listed Router Session through the workspace from the Kanban peek inspector', async () => {
  serve()
  const { ctx, main } = fixture(['router-1'])
  const view = await render(main, { t })
  await openRouterThroughPeek(view.container)
  expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('router-1')
  view.dispose()
})

it('reports a Session missing from the catalog in the interface language', async () => {
  serve()
  const { ctx, main } = fixture([])
  const view = await render(main, { t })
  await openRouterThroughPeek(view.container)
  expect(ctx.uiWorkspace.openSession).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(zh.sessionNotListed)
  view.dispose()
})

it('polls one request at a time, keeps the data while new dependencies load, and polls less while hidden', async () => {
  vi.useFakeTimers()
  const calls: { limit: number; done: (value: string[]) => void }[] = []
  let shown: { data?: string[]; limit: number } = { limit: 0 }
  let setLimit = (_limit: number) => {}
  function Harness() {
    const [limit, update] = useState(1)
    setLimit = update
    const { data } = usePoll(() => new Promise<string[]>(done => { calls.push({ limit, done }) }), [limit], 1000)
    shown = { ...data ? { data } : {}, limit }
    return null
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => { root.render(<Harness />) })
  expect(calls).toHaveLength(1)
  // A slow response holds the next poll back instead of overlapping.
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(calls).toHaveLength(1)
  await act(async () => { calls[0]!.done(['a']) })
  expect(shown.data).toEqual(['a'])
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(calls).toHaveLength(2)
  await act(async () => { setLimit(2) })
  expect(shown).toEqual({ data: ['a'], limit: 2 })
  await act(async () => { calls[2]!.done(['a', 'b']) })
  expect(shown.data).toEqual(['a', 'b'])
  // A late response to the superseded request must not replace the newer result.
  await act(async () => { calls[1]!.done(['stale']) })
  expect(shown.data).toEqual(['a', 'b'])
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  await act(async () => { calls[3]!.done(['a', 'b']) })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(calls).toHaveLength(4)
  hidden.mockRestore()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(calls).toHaveLength(5)
  act(() => { root.unmount() })
  vi.useRealTimers()
})

it('tells a dsh-superagent that does not answer from a record it does not have, and words each failure by what failed', async () => {
  const messages = { offline: 'offline', notRunning: 'not running', serverError: (status: number) => `server ${status}`,
    requestFailed: (status: number) => `request ${status}`, setup: () => 'setup', user: ({ code }: { code: string }) => `user ${code}` }
  const call = caller(() => messages)
  const failure = async (answer: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(answer))
    const error = await call('GET tickets/:id', { id: 't1' }).then(() => undefined, (thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ApiError)
    const { message, status, missing, details } = error as ApiError
    return { message, status, missing, unreachable: !!details.unreachable }
  }
  expect(await failure(async () => { throw new TypeError('Failed to fetch') })).toEqual({ message: 'offline', status: 0, missing: false,
    unreachable: true })
  // DSH's web server answers an empty 404 while dsh-superagent's routes are unregistered.
  expect(await failure(async () => new Response(null, { status: 404 }))).toEqual({ message: 'not running', status: 404, missing: false,
    unreachable: true })
  expect(await failure(async () => new Response(null, { status: 502 }))).toEqual({ message: 'server 502', status: 502, missing: false,
    unreachable: true })
  expect(await failure(async () => new Response('<html>Bad request</html>', { status: 400 }))).toEqual({ message: 'request 400',
    status: 400, missing: false, unreachable: false })
  expect(await failure(async () => Response.json({ error: 'Unknown ticket', code: 'unknownTicket' }, { status: 404 }))).toEqual({
    message: 'user unknownTicket', status: 404, missing: true, unreachable: false })
})
