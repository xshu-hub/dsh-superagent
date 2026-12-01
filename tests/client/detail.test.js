import assert from 'node:assert/strict'
import test from 'node:test'
import { createDetail } from '../../src/client/detail.js'

const h = (type, props, ...children) => typeof type === 'function'
  ? type({ ...props, children }) : { type, props: props ?? {}, children }
const walk = value => Array.isArray(value) ? value.flatMap(walk)
  : value && typeof value === 'object' ? [value, ...walk(value.children)]
    : typeof value === 'string' ? [value] : []
const text = value => walk(value).filter(piece => typeof piece === 'string').join('')
const region = (tree, label) => {
  const all = walk(tree)
  const node = all.find(item => /^h[234]$/.test(item?.type) && text(item) === label)
  assert.ok(node, `heading ${label} is exposed`)
  const result = all.find(item => item?.props?.['aria-labelledby'] === node.props.id)
  assert.ok(result, `region ${label} has a matching label`)
  return result
}
const Button = ({ children, tone, icon, ...props }) => h('button', { type: 'button', ...props }, children)
const Canvas = ({ ticket, fresh }) => h('div', { 'data-canvas-ticket': ticket.id, 'data-canvas-fresh': fresh })
const Detail = createDetail({ createElement: h, useId: () => 'detail' }, {
  Button, Canvas, Status: ({ ticket, t }) => h('span', null, t(ticket.status)),
  stamp: (at, precision) => at && Number.isFinite(Date.parse(at)) ? h('time', { dateTime: at, 'data-precision': precision }, at) : null,
})
const present = (ticket = {}, props = {}) => Detail({
  t: (key, args) => args?.revision != null ? `${key} ${args.revision}` : key,
  ticket: { id: 'sa-abcdabcd-1234-1234-1234-1234abcdabcd', title: '交接简报', workspaceId: 'uid-1', workspaceLabel: '演示工作区',
    status: 'needs-review', epoch: 2, objective: '只使用已有材料。', acceptance: '分开列出事实和待确认事项。', ...ticket },
  backLabel: '返回任务看板', back() {}, setDetailView() {}, ...props,
})

test('the breadcrumb contains the real workspace and short ticket reference; actions keep their routing', () => {
  const title = '用于核对很长标题的中文'.repeat(12) + '\u200B' + 'UnbrokenIdentifier'.repeat(8)
  const workspaceLabel = '很长的工作区名称'.repeat(15) + '\u200B'
  const id = 'sa-abcdabcd-1234-1234-1234-1234abcdabcd'
  const navigated = []
  const focusHeading = { current: null }
  const view = present({ id, title, workspaceLabel }, {
    focusHeading, back: () => navigated.push('back'), showExecution: () => navigated.push('routing'),
    setDetailView: next => navigated.push(next),
  })
  const all = walk(view)
  const breadcrumb = all.find(item => item?.type === 'nav' && item.props['aria-label'] === 'ticketBreadcrumb')
  assert.equal(text(breadcrumb), `返回任务看板/${workspaceLabel}/${id.slice(0, 11)}`)
  assert.equal(walk(breadcrumb).find(item => item?.props?.['aria-current'] === 'page').props.title, id)
  assert.equal(all.find(item => item?.type === 'h2').props.ref, focusHeading)
  assert.equal(text(all.find(item => item?.type === 'h2')), title)
  assert.equal(all.filter(item => item === 'needs-review').length, 1)
  assert.equal(all.filter(item => item === workspaceLabel).length, 1)
  assert.ok(walk(region(view, 'properties')).includes(id))
  for (const label of ['返回任务看板', 'openExecution', 'flowTitle']) all.find(item => item?.type === 'button' && text(item) === label).props.onClick()
  assert.deepEqual(navigated, ['back', 'routing', 'canvas'])
})

test('the current question is the first document and contains the exact native reply element', () => {
  const exactQuestion = '开场前何时交接？\n谁接收？'
  const nativeReply = h('button', { type: 'button' }, 'Reply in originally bound DSH conversation')
  const view = present({ status: 'waiting', question: { id: 'q', revision: 3, text: exactQuestion }, candidate: { revision: 2, report: 'Not the current result' } }, { replyChat: nativeReply })
  const question = region(view, 'question')
  assert.ok(walk(question).includes(exactQuestion))
  assert.ok(walk(question).includes(nativeReply))
  assert.ok(!walk(view).includes('Not the current result'))
  assert.deepEqual(walk(view).filter(item => item?.type === 'h3').map(text), ['question', 'ticketContext', 'properties', 'activity'])
  assert.ok(!walk(view).some(item => ['form', 'textarea', 'input'].includes(item?.type)))
})

test('candidate text and evidence remain verbatim; context is not duplicated in properties', () => {
  const report = '开场安排\n\n• 确认时间  <note>原文</note>\n\n待确认：备用物料。'
  const view = present({ candidate: { revision: 6, report } })
  const reading = walk(region(view, 'report'))
  assert.ok(reading.includes(report))
  assert.ok(reading.includes('revision 6'))
  assert.ok(reading.includes('reportSource') && reading.includes('machineEvidence'))
  assert.ok(!reading.some(item => item?.props?.dangerouslySetInnerHTML))
  const context = walk(region(view, 'ticketContext'))
  for (const phrase of ['只使用已有材料。', '分开列出事实和待确认事项。']) {
    assert.ok(context.includes(phrase))
    assert.equal(walk(view).filter(item => item === phrase).length, 1)
  }
})

test('review decisions use recorded times; receipts show only factual states and submission order', () => {
  const reviews = Object.freeze([
    { candidateRevision: 4, decidedAt: '2026-11-30T10:00:00+08:00', decision: 'changes-requested', note: 'earlier review' },
    { candidateRevision: 6, decidedAt: '2026-11-30T05:00:00Z', decision: 'approved', note: 'latest review' },
    { candidateRevision: 5, decision: 'changes-requested', note: 'undated review' },
  ])
  const inputs = Object.freeze([{ id: 'one', state: 'responded', text: 'first submission' }, { id: 'two', state: 'queued', text: 'second submission' }])
  const view = present({ status: 'completed', reviews, inputs })
  const decisions = walk(region(view, 'reviewHistory'))
  assert.ok(decisions.includes('historyOrder'))
  assert.deepEqual(decisions.filter(item => typeof item === 'string' && item.endsWith('review')), ['latest review', 'earlier review', 'undated review'])
  assert.deepEqual(decisions.filter(item => item?.type === 'time').map(item => item.props.dateTime), [reviews[1].decidedAt, reviews[0].decidedAt])
  const receipts = walk(region(view, 'receipts'))
  assert.ok(receipts.includes('receiptsOrder'))
  assert.deepEqual(receipts.filter(item => typeof item === 'string' && item.endsWith('submission')), ['second submission', 'first submission'])
  assert.ok(receipts.includes('responded') && receipts.includes('inputQueued'))
  assert.ok(!receipts.some(item => item?.type === 'time'))
})

test('the canvas remains a separate view; stale and blocked data retain their distinct feedback', () => {
  const view = present({ status: 'blocked', executionUncertain: true, error: 'Existing recorded failure' }, { detailView: 'canvas', fresh: false })
  const all = walk(view)
  assert.ok(all.includes('blockedUnknownNote') && all.includes('Existing recorded failure'))
  assert.ok(!all.includes('ticketContext'))
  assert.equal(all.find(item => item?.props?.['data-canvas-ticket']).props['data-canvas-fresh'], false)
  assert.deepEqual(all.filter(item => item?.type === 'button' && 'aria-pressed' in item.props).map(item => item.props['aria-pressed']), [false, true])
  assert.ok(walk(present({ status: 'queued' })).includes('awaitingResult'))
})
