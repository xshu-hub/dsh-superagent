import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { decisionMark, displayStatusMark, reportDot, ticketMark } from '../src/client/marks.ts'
import { translator } from './fixtures/panel.tsx'

const t = translator(zh)

it('marks each Ticket stage and displayStatus accurately, spinning only while actively turning', () => {
  const marks = [{ stage: 'person', action: 'answer' }, { stage: 'person', action: 'review' }, { stage: 'person', action: 'blocked' },
    { stage: 'person', action: 'failed' }, { stage: 'person', action: 'delivery' },
    { stage: 'working' }, { stage: 'idle' }] as const
  expect(marks.map(stage => { const { label, tone, dot, icon } = ticketMark(t, { ...stage, ended: undefined }); return [label, tone, dot,
    icon] })).toEqual([
    ['等待你的回复', 'warning', 'warning', 'ask'], ['待检阅结果', 'success', 'done', 'review'], ['执行受阻', 'warning', 'warning', 'blocked'],
    ['执行失败', 'danger', 'error', 'alert'], ['输入未送达', 'warning', 'warning', 'inbox'],
    ['执行中', 'info', 'ongoing', 'running'], ['空闲待追问', 'neutral', 'idle', 'clock']])
  const ended = (['completed', 'merged', 'closed', 'dropped', 'stopped'] as const).map(outcome => ticketMark(t, { stage: 'ended',
    ended: { at: '', by: outcome === 'stopped' ? 'human' : 'executor', outcome } }))
  expect(ended.map(mark => mark.label)).toEqual(['已完成', '已合并', '已关闭', '无需处理', '人工停止'])
  expect(new Set(ended.map(({ tone, dot, icon }) => `${tone} ${dot} ${icon}`))).toEqual(new Set(['neutral idle stop']))
  expect(['failed', 'blocked', 'waiting', 'ready', 'progress', undefined].map(reportDot)).toEqual(['error', 'warning', 'warning', 'done',
    'ongoing', 'ongoing'])

  expect(displayStatusMark(t, {
    displayStatus: 'background_running',
    activity: { state: 'active', spinning: true, lastActivityAt: '' },
    ended: undefined,
  })).toEqual({ label: '后台运行中', tone: 'info', dot: 'ongoing', icon: 'running' })
  expect(displayStatusMark(t, {
    displayStatus: 'awaiting_review',
    activity: { state: 'idle', spinning: false, lastActivityAt: '' },
    ended: undefined,
  })).toEqual({ label: '待检阅', tone: 'success', dot: 'done', icon: 'review' })
  expect(displayStatusMark(t, {
    displayStatus: 'starting',
    activity: { state: 'idle', spinning: false, lastActivityAt: '' },
    ended: undefined,
  })).toEqual({ label: '待启动', tone: 'neutral', dot: 'idle', icon: 'clock' })
})

it('marks each Decision outcome shown on Ticket detail pages', () => {
  const decisions = (['accept', 'reopen', 'stop', 'ignore', 'unavailable', 'wouldAccept'] as const).map(outcome => decisionMark(t, outcome))
  expect(decisions.map(({ label, tone, dot, icon }) => [label, tone, dot, icon])).toEqual([['接单', 'success', 'done', 'decision'],
    ['续做', 'success', 'done', 'refresh'], ['停止', 'danger', 'idle', 'stop'], ['忽略', 'neutral', 'idle', 'dismiss'],
    ['未完成', 'warning', 'warning', 'alert'], ['忽略（可接单，仅观察）', 'warning', 'idle', 'dismiss']])
})
