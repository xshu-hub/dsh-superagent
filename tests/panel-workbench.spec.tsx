// @vitest-environment jsdom
// 5-lane Kanban board: empty 5-lane rendering, inline topbar filters & search, ultra-long boundaries, and collapsible IssuePeek.
import { act } from 'react'
import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { usePanel, mount, settle, all, click, find, text, type } from './fixtures/panel.tsx'
import { problemOf, server, ticketDetail, ticketSummary } from './fixtures/panel-server.ts'

usePanel()

it('renders all 5 Kanban lanes with zero counts when there are no tickets', async () => {
  server.tickets = { open: [], ended: [] }
  await mount()
  expect(document.querySelector('.dt-empty-card')).toBeNull()
  expect(all('.dt-col')).toHaveLength(5)
  expect(all('.dt-col .dt-col-count').map(el => el.textContent)).toEqual(['0', '0', '0', '0', '0'])
  expect(all('.dt-card')).toHaveLength(0)
  expect(all('.dt-fchip')).toHaveLength(3)
})

it('renders 5-lane cards with inline topbar filter pills and instant search', async () => {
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

  expect(all('.dt-col .dt-col-count').map(el => el.textContent)).toEqual(['1', '4', '1', '1', '1'])

  // Filter by "进行中" inline chip -> 4 running cards visible.
  const workingBtn = all('.dt-fchip')[1]!
  await click(workingBtn)
  expect(all('.dt-card')).toHaveLength(4)

  // Filter by "待你处理" inline chip -> 1 blocked card visible.
  const blockedBtn = all('.dt-fchip')[2]!
  await click(blockedBtn)
  expect(all('.dt-card')).toHaveLength(1)

  // Search non-matching text -> empty-filter bar with reset button restores all 8 cards.
  const searchInput = document.querySelector<HTMLInputElement>('.dt-board-search')!
  await type(searchInput, 'no-such-ticket')
  expect(all('.dt-card')).toHaveLength(0)
  expect(text()).toContain(zh.filterEmpty)
  await click(find(zh.filterReset))
  expect(all('.dt-card')).toHaveLength(8)

  // Search by SA-# number.
  await type(searchInput, 'SA-7')
  expect(all('.dt-card')).toHaveLength(1)
  expect(all('.dt-card')[0]?.textContent).toContain('确认数据库迁移窗口')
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
  expect(all('.dt-card-title')[1]?.textContent).toBe('SA-11')

  await click(all('.dt-card')[0]!)
  await settle()
  const peek = document.querySelector('aside.dt-peek')!
  expect(peek.textContent).toContain('48.92M')
  expect(peek.textContent).toContain('5h 31m')
  expect(peek.textContent).toContain(zh.peekNoSummary)
  expect(peek.querySelectorAll('.dt-file-row')).toHaveLength(40)
  expect(peek.textContent).toContain('+12480')
})

it('supports collapsible IssuePeek sections without secondary tabs, applied-memory jump, J/K stepping, Escape focus restoration, and setup banners', async () => {
  server.setup.problem = problemOf('gitTooOld')
  server.memories.entries = [{
    scope: 'project', dimension: 'report_style', condition: 'default', value: '精简回执',
    basis: 'explicit', version: 2, effective: true, sources: [],
  }]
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
  expect(all('[role="tab"]')).toHaveLength(3)
  expect(peek().textContent).toContain('已完成根因定位与单元测试')
  expect(peek().textContent).toContain('2.3k')
  expect(peek().textContent).toContain('src/login.tsx')
  expect(peek().textContent).toContain('精简回执')

  // Expand Background & Timeline disclosure sections in-place.
  const rows = [...peek().querySelectorAll<HTMLElement>('[data-disclosure-row]')]
  await click(rows[2]!)
  expect(peek().textContent).toContain('sub-1')
  expect(peek().textContent).toContain('npm test')
  await click(rows[3]!)
  expect(peek().textContent).toContain('修一下登录页回归')

  // J steps to t2; K steps back to t1.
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
