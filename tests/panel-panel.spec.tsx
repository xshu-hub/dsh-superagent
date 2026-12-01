// @vitest-environment jsdom
// Pure Kanban chrome, route persistence, glossary dialog, and host-down / HTTP 500 / 404 exception recovery.
import { expect, it } from 'vitest'
import { en, zh } from '../src/client/locales.ts'
import { usePanel, mount, remount, settle, all, click, text, find } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()

it('renders a pure Kanban board without top title, search box, concurrency cap, or list view switcher', async () => {
  await mount()
  expect(document.querySelector('h1')).toBeNull()
  expect(document.querySelector('input[type="search"]')).toBeNull()
  expect(text()).not.toContain('0 / 3')
  expect(text()).not.toContain('列表')
  expect(all('.dt-col').map(col => col.querySelector('.dt-col-title')?.textContent)).toEqual([
    zh['lane.todo'],
    zh['lane.in_progress'],
    zh['lane.in_review'],
    zh['lane.blocked'],
    zh['lane.done'],
  ])
})

it('expands a peeked card to the full Ticket detail page and restores that route after a remount', async () => {
  await mount()
  await click(find(zh.peekTicket.replace('{title}', '修复回归')))
  await settle()
  await click(zh.openFullTicket)
  expect(document.querySelector('.dt-page-title h2')?.textContent).toContain('修复回归')
  await remount()
  expect(document.querySelector('.dt-page-title h2')?.textContent).toContain('修复回归')
})

it('shows domain terms in the interface language only and lists both languages in the (?) glossary modal', async () => {
  await mount(en)
  expect(all('[role="tab"]')).toHaveLength(0)
  await click('Glossary')
  const dialog = document.querySelector('[role="dialog"]')!
  const row = [...dialog.querySelectorAll('tr')].find(item => item.textContent?.startsWith('Ticket'))!
  expect([...row.querySelectorAll('td')].map(cell => cell.textContent)).toEqual(['Ticket', '工单', en['meaning.ticket']])
  expect(dialog.textContent).toContain('Accept 接单')
  expect([...dialog.querySelectorAll('th.dt-glossary-group')].map(cell => cell.textContent)).toEqual([
    en['glossaryGroup.roles'], en['glossaryGroup.workflow'], en['glossaryGroup.execution'],
  ])
})

it('handles host-down 404 and recovers cleanly when Retry is clicked', async () => {
  server.down = true
  await mount()
  expect(text()).toContain(zh.hostNotRunning)
  expect(text()).not.toContain('404')
  server.down = false
  await click(zh.retryLoad)
  await settle()
  expect(all('.dt-col')).toHaveLength(5)
  expect(text()).toContain('修复回归')
})

it('handles HTTP 500 on ticket loading and recovers on Retry without crashing', async () => {
  server.failTickets = { status: 500, error: '' }
  await mount()
  expect(text()).toContain('500')
  delete server.failTickets
  await click(zh.retryLoad)
  await settle()
  expect(text()).toContain('修复回归')
})

it('handles missing 404 Ticket detail inside IssuePeek gracefully without unmounting the board', async () => {
  server.failDetail = { t1: { status: 404, error: 'Ticket not found', code: 'unknownTicket' } }
  delete server.ticketDetails.t1
  await mount()
  await click(find(zh.peekTicket.replace('{title}', '修复回归')))
  await settle()
  expect(document.querySelector('aside.dt-peek')).not.toBeNull()
  await click(find(zh['inspectorTab.changes'], '[role="tab"]'))
  expect(document.querySelector('aside.dt-peek')?.textContent).toContain(zh.ticketNotFound)
  expect(all('.dt-col')).toHaveLength(5)
})
