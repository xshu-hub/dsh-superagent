// @vitest-environment jsdom
// Single-layer 3-Tab shell, tab persistence, glossary dialog, and host-down / HTTP 500 / 404 exception recovery.
import { expect, it } from 'vitest'
import { en, zh } from '../src/client/locales.ts'
import { usePanel, mount, remount, settle, all, click, text, find } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()

it('renders a slim 48px single-layer 3-Tab header without top brand heading or fake launch button', async () => {
  await mount()
  expect(document.querySelector('h1')).toBeNull()
  expect(text()).not.toContain('0 / 3')
  expect(all('[role="tab"]').map(tab => tab.textContent?.replace(/\d+$/, '').trim())).toEqual([
    zh.tabBoard,
    zh.tabProjectMemory,
    zh.tabPersonalProfile,
  ])
  expect(all('.dt-col').map(col => col.querySelector('.dt-col-title')?.textContent)).toEqual([
    zh['lane.todo'],
    zh['lane.in_progress'],
    zh['lane.in_review'],
    zh['lane.blocked'],
    zh['lane.done'],
  ])
})

it('persists the active primary Tab across remounts without secondary back buttons', async () => {
  await mount()
  const projectTab = all('[role="tab"]')[1]!
  await click(projectTab)
  expect(projectTab.getAttribute('aria-selected')).toBe('true')
  await remount()
  expect(all('[role="tab"]')[1]?.getAttribute('aria-selected')).toBe('true')
  const personalTab = all('[role="tab"]')[2]!
  await click(personalTab)
  expect(document.querySelector('.dt-repo-select')).toBeNull()
  await remount()
  expect(all('[role="tab"]')[2]?.getAttribute('aria-selected')).toBe('true')
})

it('shows domain terms in the interface language only and lists both languages in the (?) glossary modal', async () => {
  await mount(en)
  expect(all('[role="tab"]')).toHaveLength(3)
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
  const peek = document.querySelector('aside.dt-peek')!
  expect(peek).not.toBeNull()
  // No secondary tabs inside IssuePeek; only the 3 top-level primary tabs exist.
  expect(all('[role="tab"]')).toHaveLength(3)
  expect(peek.textContent).toContain(zh.ticketNotFound)
  expect(all('.dt-col')).toHaveLength(5)
})
