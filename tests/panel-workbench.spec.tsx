// @vitest-environment jsdom
// Execution workbench redesign: quick chat header action, 4-column stage Kanban board, and Linear split-peek inspector.
import { act } from 'react'
import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { usePanel, mount, all, click, find, text } from './fixtures/panel.tsx'
import { server, ticketSummary } from './fixtures/panel-server.ts'

usePanel()
it('starts a DSH Superagent conversation directly from the command header', async () => {
  await mount()
  await click(zh.quickChat)
  expect(server.requests.some(request => request.path === 'sources/dsh/conversations' && request.method === 'POST')).toBe(true)
  expect(server.opened).toEqual(['dsh-chat-new'])
})

it('switches Execution to the 4-column stage Kanban board and opens a Ticket from a card', async () => {
  server.tickets.open = [
    ticketSummary({ id: 'tp', title: '确认部署环境', attention: { id: 'q1', question: '请选择环境' },
      note: { text: '请选择环境', error: false } }, { stage: 'person', action: 'answer' }),
    ticketSummary({ id: 't1', title: '修复回归', summary: '正在验证回归测试' }, { stage: 'working' }),
    ticketSummary({ id: 'ti', title: '等待跟进工单', summary: '首轮完成，等待反馈' }, { stage: 'idle' }),
  ]
  server.tickets.ended = [
    ticketSummary({ id: 'te', title: '旧工单', state: 'ended', actions: { retry: false, stop: false },
      ended: { at: '2026-09-20T00:00:00Z', by: 'human', outcome: 'stopped' } }, { stage: 'ended' }),
  ]
  await mount()
  await click(zh['tab.execution'])
  // Sub-view switcher uses Pill buttons, keeping top-level [role="tab"] strictly to the 6 main tabs.
  expect(all('[role="tab"]')).toHaveLength(6)
  await click(zh.viewBoard)
  const columns = all('.dt-board-col').map(column => ({
    key: column.dataset.col,
    title: column.querySelector('.dt-board-title')?.textContent,
    count: column.querySelector('.dt-board-count')?.textContent,
    cards: [...column.querySelectorAll('.dt-board-card-title')].map(button => button.textContent),
  }))
  expect(columns).toEqual([
    { key: 'person', title: zh['ticketFilter.person'], count: '1', cards: ['确认部署环境'] },
    { key: 'working', title: zh['ticketFilter.working'], count: '1', cards: ['修复回归'] },
    { key: 'idle', title: zh['ticketFilter.idle'], count: '1', cards: ['等待跟进工单'] },
    { key: 'ended', title: zh['ticketFilter.ended'], count: '1', cards: ['旧工单'] },
  ])
  await click(find('修复回归', '.dt-board-card-title'))
  expect(document.querySelector('.dt-page-title h2')?.textContent).toBe('修复回归')
})

it('opens, switches, and closes the split-peek inspector on Escape with focus restoration in List and Board views', async () => {
  server.tickets.open = [
    ticketSummary({ id: 't1', title: '修复回归', summary: '已完成根因定位与单元测试' }, { stage: 'working' }),
    ticketSummary({ id: 't2', title: '待回答工单', summary: '等待用户确认端口',
      attention: { id: 'q2', question: '请确认监听端口' } }, { stage: 'person', action: 'answer' }),
  ]
  await mount()
  await click(zh['tab.execution'])
  const peekT1 = find(zh.peekTicket.replace('{title}', '修复回归'))
  peekT1.focus()
  await click(peekT1)
  expect(document.querySelector('aside.dt-peek')?.textContent).toContain('已完成根因定位与单元测试')
  expect(document.querySelector('.dt-ticket[data-peeked]')).not.toBeNull()
  // Switch to another ticket in-place.
  await click(find(zh.peekTicket.replace('{title}', '待回答工单')))
  expect(document.querySelector('aside.dt-peek')?.textContent).toContain('请确认监听端口')
  // Press Escape to close and restore focus to the last peek opener.
  const peekT2 = find(zh.peekTicket.replace('{title}', '待回答工单'))
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
  expect(document.querySelector('aside.dt-peek')).toBeNull()
  expect(document.activeElement).toBe(peekT2)
  // Open peek from Board mode and jump to the full Ticket page.
  await click(zh.viewBoard)
  await click(find(zh.peekTicket.replace('{title}', '修复回归')))
  expect(document.querySelector('aside.dt-peek')).not.toBeNull()
  expect(text()).toContain(zh.openFullTicket)
  await click(zh.openFullTicket)
  expect(document.querySelector('.dt-page-title h2')?.textContent).toBe('修复回归')
})
