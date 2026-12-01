// @vitest-environment jsdom
// Multica-aligned 5-lane Kanban board: empty state, normal multi-lane data, filters, ultra-long boundary data, and IssuePeek.
import { act } from 'react'
import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { usePanel, mount, settle, all, click, find, text } from './fixtures/panel.tsx'
import { problemOf, server, ticketDetail, ticketSummary } from './fixtures/panel-server.ts'

usePanel()

it('renders clean empty 5-column Kanban tracks with zero counts and no WorkingChip when there are 0 tickets', async () => {
  server.tickets = { open: [], ended: [] }
  await mount()
  const cols = all('.dt-col')
  expect(cols).toHaveLength(5)
  expect(cols.map(col => col.querySelector('.dt-col-count')?.textContent)).toEqual(['0', '0', '0', '0', '0'])
  expect(all('.dt-card')).toHaveLength(0)
  expect(document.querySelector('.dt-working-chip')).toBeNull()
})

it('renders Multica 5-lane cards, WorkingChip avatar stack (+N overflow), and Multica status/agent filters', async () => {
  server.tickets = {
    open: [
      ticketSummary({
        id: 't-todo', number: 1, title: '初始化隔离工作树', lane: 'todo', displayStatus: 'starting',
        activity: { state: 'idle', spinning: false, lastActivityAt: '2026-09-23T00:00:00Z' },
      }, { stage: 'working' }),
      ticketSummary({ id: 't-run1', number: 2, title: '重构支付回调', model: 'deepseek/deepseek-chat' }, { stage: 'working' }),
      ticketSummary({ id: 't-run2', number: 3, title: '补充鉴权端到端测试', model: 'deepseek/deepseek-reasoner' }, { stage: 'working' }),
      ticketSummary({ id: 't-run3', number: 4, title: '优化 SQLite 索引', model: 'deepseek/deepseek-flash' }, { stage: 'working' }),
      ticketSummary({
        id: 't-run4', number: 5, title: '修复 WebSocket 重连', model: 'deepseek/deepseek-coder',
        background: { runningJobs: 2, runningSubagents: 1 },
      }, { stage: 'working' }),
      ticketSummary({ id: 't-rev', number: 6, title: '升级依赖锁文件' }, { stage: 'person', action: 'review' }),
      ticketSummary({
        id: 't-blk', number: 7, title: '确认数据库迁移窗口',
        attention: { id: 'q1', question: '是否在今晚执行迁移？' },
      }, { stage: 'person', action: 'answer' }),
    ],
    ended: [
      ticketSummary({
        id: 't-done', number: 8, title: '清理废弃设置模块', state: 'ended',
        ended: { at: '2026-09-22T00:00:00Z', by: 'executor', outcome: 'completed' },
      }, { stage: 'ended' }),
    ],
  }
  await mount()

  // All 5 columns populated with accurate counts: 1, 4, 1, 1, 1.
  expect(all('.dt-col .dt-col-count').map(el => el.textContent)).toEqual(['1', '4', '1', '1', '1'])

  // Top-right WorkingChip shows 3 avatars + "+1" overflow badge and total "4".
  const workingChip = document.querySelector<HTMLButtonElement>('.dt-working-chip')!
  expect(workingChip).not.toBeNull()
  expect(workingChip.querySelector('.dt-avatar-more')?.textContent).toBe('+1')
  expect(workingChip.querySelector('.dt-working-chip-count')?.textContent).toBe('4')

  // Clicking WorkingChip toggles "Agents working" scope (4 cards visible).
  await click(workingChip)
  expect(all('.dt-card')).toHaveLength(4)
  await click(workingChip)
  expect(all('.dt-card')).toHaveLength(8)

  // Multica Filter Popover: filter by status "已阻塞", verify active chip, then reset.
  await click(find(zh.filterTooltip))
  const blockedCheck = [...document.querySelectorAll<HTMLButtonElement>('.dt-filter-pop [role="checkbox"]')]
    .find(btn => btn.textContent?.includes(zh['lane.blocked']))!
  await click(blockedCheck)
  expect(all('.dt-col')).toHaveLength(1)
  expect(all('.dt-card')).toHaveLength(1)
  expect(document.querySelector('.dt-filter-chip')?.textContent).toContain(zh['lane.blocked'])

  // Combine with impossible agent state ("运行中" + "已阻塞") -> shows empty-filter bar with one-click reset.
  const runningCheck = [...document.querySelectorAll<HTMLButtonElement>('.dt-filter-pop [role="checkbox"]')]
    .find(btn => btn.textContent?.includes(zh.filterAgentRunning))!
  await click(runningCheck)
  expect(all('.dt-card')).toHaveLength(0)
  expect(text()).toContain(zh.filterEmpty)
  await click(find(zh.filterClear))
  expect(all('.dt-col')).toHaveLength(5)
  expect(all('.dt-card')).toHaveLength(8)
})

it('handles ultra-long unbroken strings, empty titles, huge token numbers, and 55-card dense columns cleanly', async () => {
  const longToken = `https://artifacts.internal.corp.example.com/v2/sha256/${'9f86d081884c7d659a2feaa0c55ad015'.repeat(8)}`
  const longWorktree = `feature/super-long-branch-name-${'with-nested-segments-'.repeat(7)}end`
  const bulkRunning = Array.from({ length: 55 }, (_, index) => ticketSummary({
    id: `bulk-${index + 1}`,
    number: index + 10,
    title: index === 0 ? `超长标题边界测试 ${longToken}` : index === 1 ? '   ' : `并发压测任务 #${index + 1}`,
    worktreeName: index === 0 ? longWorktree : `wt-${index + 1}`,
    model: index === 0 ? `custom-provider/${'ultra-long-model-identifier-'.repeat(4)}v9` : 'deepseek-chat',
    durationMs: 19_865_000,
    summary: '',
    threads: [],
  }, { stage: 'working' }))

  server.tickets = { open: bulkRunning, ended: [] }
  server.ticketDetails['bulk-1'] = ticketDetail({
    ...bulkRunning[0],
    originPrompt: `${longToken}\n\n${'超长多段需求描述与代码块验证。'.repeat(30)}`,
    summary: '',
    workspace: {
      directory: `/var/lib/dsh-superagent/worktrees/${longWorktree}`,
      worktreeName: longWorktree,
      git: {
        branch: longWorktree,
        head: 'deadbeef',
        dirty: true,
        additions: 12480,
        deletions: 3910,
        changedFiles: Array.from({ length: 40 }, (_, idx) => ({
          path: `packages/deeply/nested/module_${idx}/${'sub_'.repeat(8)}component_${idx}.tsx`,
          status: idx % 3 === 0 ? 'added' : idx % 3 === 1 ? 'deleted' : 'modified',
          additions: 312,
          deletions: 97,
        })),
        commits: [{ hash: 'deadbeef', subject: `feat: ${longToken}`, at: '2026-09-22T00:05:00Z' }],
      },
    },
    telemetry: {
      model: 'deepseek-reasoner',
      turns: 48,
      steps: 312,
      toolCalls: 640,
      recentTools: [{ name: 'bash', preview: longToken }],
      usage: { inputTokens: 32_000_000, outputTokens: 4_920_100, cacheReadTokens: 12_000_000, reasoningTokens: 0, totalTokens: 48_920_100 },
    },
  })

  await mount()
  expect(all('.dt-card')).toHaveLength(55)
  // Empty whitespace title falls back cleanly to SA-# identifier.
  expect(all('.dt-card-title')[1]?.textContent).toBe('SA-11')

  // Open floating IssuePeek on the ultra-long card and verify formatted huge telemetry & 40 changed files.
  await click(all('.dt-card')[0]!)
  await settle()
  const peek = document.querySelector('aside.dt-peek')!
  expect(peek.textContent).toContain('48.92M')
  expect(peek.textContent).toContain('5h 31m')
  expect(peek.textContent).toContain(zh.peekNoSummary)

  await click(find(zh['inspectorTab.changes'], '[role="tab"]'))
  expect(peek.querySelectorAll('.dt-file-row')).toHaveLength(40)
  expect(peek.textContent).toContain('+12480')
})

it('supports 4-tab inspection, J/K card stepping, Escape focus restoration, and setup problem banners', async () => {
  server.setup.problem = problemOf('gitTooOld')
  server.tickets.open = [
    ticketSummary({ id: 't1', number: 1, title: '修复回归', summary: '已完成根因定位与单元测试' }, { stage: 'working' }),
    ticketSummary({
      id: 't2', number: 2, title: '待回答工单', summary: '等待用户确认端口',
      attention: { id: 'q2', question: '请确认监听端口' },
    }, { stage: 'person', action: 'answer' }),
  ]
  await mount()
  expect(document.querySelector('.dt-setup-strip')?.textContent).toContain('git 2.32')

  const card1 = find(zh.peekTicket.replace('{title}', '修复回归'))
  card1.focus()
  await click(card1)
  await settle()
  const peek = () => document.querySelector('aside.dt-peek')!
  expect(peek().textContent).toContain('已完成根因定位与单元测试')
  expect(peek().textContent).toContain('2.3k')

  await click(find(zh['inspectorTab.changes'], '[role="tab"]'))
  expect(peek().textContent).toContain('src/login.tsx')

  await click(find(zh['inspectorTab.tasks'], '[role="tab"]'))
  expect(peek().textContent).toContain('sub-1')
  expect(peek().textContent).toContain('npm test')

  await click(find(zh['inspectorTab.timeline'], '[role="tab"]'))
  expect(peek().textContent).toContain('修一下登录页回归')

  // J steps to the next visible card (t2) in-place; K steps back to t1.
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', cancelable: true })) })
  await settle()
  expect(peek().querySelector('.dt-peek-id')?.textContent).toBe('SA-2')

  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', cancelable: true })) })
  await settle()
  expect(peek().querySelector('.dt-peek-id')?.textContent).toBe('SA-1')

  // Escape closes IssuePeek and restores focus to card1.
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
  expect(document.querySelector('aside.dt-peek')).toBeNull()
  expect(document.activeElement).toBe(card1)
})
