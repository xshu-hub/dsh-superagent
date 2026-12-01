// Render a current-state map, not an inferred event history or an editable DAG.
const route = {
  queued: ['worker', 'queued', 'ready'],
  running: ['worker', 'running', 'live'],
  waiting: ['answer', 'waiting', 'wait'],
  'needs-review': ['review', 'needs-review', 'wait'],
  completed: ['closed', 'completed', 'done'],
  stopping: ['recovery', 'stopping', 'warn'],
  stopped: ['recovery', 'stopped', 'stopped'],
  blocked: ['recovery', 'blocked', 'warn'],
}
const prior = {
  waiting: { worker: 'flowAsked' },
  'needs-review': { worker: 'flowReturned' },
  completed: { worker: 'flowReturned', review: 'completed' },
}
const nodeNames = {
  registered: ['flowRegistered', 'desk'], worker: ['flowWorker', 'active'], review: ['flowReview', 'flowReviewMark'],
  closed: ['flowClosed', 'ended'], answer: ['flowAnswer', 'flowBubble'], recovery: ['flowRecovery', 'attention'],
}
// Underlap the nodes so the connectors never leave a gap at their edges.
const links = [
  ['worker', 'M220 30 H280'],
  ['review', 'M470 30 H530'],
  ['closed', 'M720 30 H780'],
  ['answer', 'M358 48 V84'],
  ['recovery', 'M406 48 V55 Q406 66 419 66 H612 Q625 66 625 78 V84'],
]
export function projectFlow(ticket, fresh = true) {
  const [current, label, tone] = Object.hasOwn(route, ticket.status) ? route[ticket.status] : ['recovery', 'unknownStatus', 'warn']
  const status = ticket.executionUncertain
    ? ticket.status === 'stopping' ? 'stoppingUnknown' : 'flowUnknown'
    : label
  const main = prior[ticket.status] ?? {}
  const nodes = Object.entries(nodeNames).map(([key, [title, icon]]) => {
    if (key === current) return { key, title, icon, label: status, tone: ticket.executionUncertain ? 'warn' : tone, current: true }
    if (key === 'registered' || Object.hasOwn(main, key)) return { key, title, icon, label: key === 'registered' ? 'flowSaved' : main[key], tone: 'done' }
    const label = key === 'worker' && current === 'recovery' ? 'flowNoResult'
      : key === 'answer' || key === 'recovery' ? 'flowInactive' : 'flowPending'
    return { key, title, icon, label, tone: 'idle' }
  })
  return { current, status, nodes, moving: fresh && !ticket.executionUncertain && ticket.status === 'running' }
}

// The ticket map and native routing view share a local motion control, not their sources of data.
export function createFlowGraphic({ h, Icon }) {
  function motion({ t, graphic, moving, paused, setPaused }) {
    // If a poll stops animation while this control is focused, leave it visible until blur.
    return h('button', { type: 'button', className: 'sa-button sa-quiet sa-flow-motion', 'aria-controls': graphic,
      'data-moving': moving || undefined, 'aria-disabled': !moving || undefined,
      onClick: () => { if (moving) setPaused(value => !value) } },
    h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35,
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: paused ? 'M6 4.5 11.5 8 6 11.5Z' : 'M6 4.5v7m4-7v7' })), t(!moving ? 'motionInactive' : paused ? 'resumeMotion' : 'pauseMotion'))
  }

  function chart({ t, graphic, paused, nodes, edges }) {
    return h('div', { className: 'sa-flow-chart' },
      h('div', { id: graphic, className: 'sa-flow-graphic', 'data-paused': paused || undefined },
        h('svg', { className: 'sa-flow-wires', viewBox: '0 0 1000 132', preserveAspectRatio: 'none', 'aria-hidden': true },
          edges.map(({ key, d, tone, live }) => h('g', { key, 'data-edge': key, 'data-tone': tone, 'data-live': live || undefined },
            h('path', { d, vectorEffect: 'non-scaling-stroke', className: 'sa-flow-edge' }),
            live && h('path', { d, vectorEffect: 'non-scaling-stroke', className: 'sa-flow-edge-motion' })))),
        h('ol', { className: 'sa-flow-nodes', role: 'list', 'aria-label': t('flowNodes') }, nodes.map(node =>
          h('li', { key: node.key, className: 'sa-flow-node', 'data-node': node.key, 'data-tone': node.tone,
            'data-current': node.current || undefined, 'data-live': node.live || undefined,
            'aria-current': node.current ? 'step' : undefined },
          h('div', { className: 'sa-flow-card' },
            h('span', { className: 'sa-flow-icon' }, h(Icon, { name: node.icon, size: 18 })),
            h('span', { className: 'sa-flow-node-copy' }, h('strong', null, t(node.title)), h('span', null, t(node.label)))))))))
  }
  return { chart, motion }
}

export function createCanvas({ h, Icon, stamp, useState, useId }) {
  const { chart, motion } = createFlowGraphic({ h, Icon })
  return function Canvas({ t, ticket, fresh, id }) {
    const [paused, setPaused] = useState(false)
    const graphic = `${useId()}-flow-graphic`
    const flow = projectFlow(ticket, fresh)
    const nodes = flow.nodes.map(node => ({ ...node, live: node.current && flow.moving }))
    const edges = links.map(([key, d]) => {
      const { tone, live } = nodes.find(node => node.key === key)
      return { key, d, tone, live }
    })
    const current = nodes.find(node => node.current)
    const summary = t(fresh ? 'flowCurrent' : 'flowStale', { node: t(current.title), state: t(flow.status) })
    return h('section', { id, className: 'sa-flow', 'aria-labelledby': `${id}-title`, 'data-stale': !fresh || undefined },
      h('header', { className: 'sa-flow-header' },
        h('div', null, h('h3', { id: `${id}-title` }, t('flowTitle')),
          h('p', { className: 'sa-flow-summary', role: 'status', 'aria-atomic': true }, summary)),
        motion({ t, graphic, moving: flow.moving, paused, setPaused })),
      h('div', { className: 'sa-flow-board' },
        chart({ t, graphic, paused: flow.moving && paused, nodes, edges })),
      h('div', { className: 'sa-flow-facts' }, h('span', null, t('flowAttempt', { attempt: ticket.epoch })), stamp(ticket.updatedAt)))
  }
}
