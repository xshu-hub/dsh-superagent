const receiptLabels = new Map([
  ['registered', 'registered'], ['queued', 'inputQueued'], ['recorded', 'recorded'],
  ['responded', 'responded'], ['canceled', 'canceled'], ['unknown', 'unknown'],
])

const reviewTime = ({ decidedAt }) => {
  const time = Date.parse(decidedAt)
  return Number.isFinite(time) ? time : -Infinity
}

export function createDetail(hooks, helpers) {
  const { createElement: h, useId } = hooks
  const { Button, Status, stamp, Canvas } = helpers

  function Facts({ t, rows }) {
    return h('dl', { className: 'sa-ticket-facts' }, rows.filter(([, value]) => value != null).map(([key, value]) =>
      h('div', { key }, h('dt', null, t(key)), h('dd', null, value))))
  }

  const revision = (t, value) => value != null && h('span', { className: 'sa-ticket-version' }, t('revision', { revision: value }))

  function ActivityGroup({ t, label, order, id, children }) {
    return h('section', { className: 'sa-ticket-activity-group', 'aria-labelledby': id },
      h('div', { className: 'sa-ticket-section-heading' }, h('h4', { id }, t(label)), h('p', { className: 'sa-meta', id: `${id}-order` }, t(order))),
      h('ol', { className: 'sa-ticket-events', role: 'list', 'aria-describedby': `${id}-order` }, children))
  }

  function Activity({ t, id, inputs, reviews }) {
    // Reviews have decision times. Receipts are current snapshots of submissions; only their append order is known.
    const reviewHistory = [...(reviews ?? [])].reverse().sort((a, b) => reviewTime(b) - reviewTime(a))
    const receipts = [...(inputs ?? [])].reverse()
    return h('section', { className: 'sa-ticket-activity', 'aria-labelledby': id },
      h('h3', { id }, t('activity')),
      reviewHistory.length > 0 && h(ActivityGroup, { t, id: `${id}-reviews`, label: 'reviewHistory', order: 'historyOrder' },
        reviewHistory.map(review => h('li', { key: review.candidateRevision },
          h('div', { className: 'sa-ticket-event-line' },
            h('strong', null, t(review.decision === 'approved' ? 'completed' : 'reviewChangesRecorded')),
            revision(t, review.candidateRevision), stamp(review.decidedAt, 'precise')),
          review.note && h('p', { className: 'sa-text', dir: 'auto' }, review.note)))),
      receipts.length > 0 && h(ActivityGroup, { t, id: `${id}-inputs`, label: 'receipts', order: 'receiptsOrder' },
        receipts.map(input => h('li', { key: input.id },
          h('div', { className: 'sa-ticket-event-line' }, h('strong', null, t(receiptLabels.get(input.state) ?? 'unknown'))),
          h('p', { className: 'sa-text', dir: 'auto' }, input.text)))),
      !reviewHistory.length && !receipts.length && h('p', { className: 'sa-meta' }, t('noActivity')))
  }

  function Context({ t, id, ticket }) {
    if (!ticket.objective && !ticket.acceptance) return null
    return h('section', { className: 'sa-ticket-context', 'aria-labelledby': id },
      h('h3', { id }, t('ticketContext')),
      ['objective', 'acceptance'].map(key => ticket[key] && h('div', { key },
        h('h4', null, t(key)), h('p', { className: 'sa-text', dir: 'auto' }, ticket[key]))))
  }

  function Properties({ t, id, ticket }) {
    return h('aside', { className: 'sa-ticket-properties', 'aria-labelledby': id },
      h('h3', { id }, t('properties')),
      h(Facts, { t, rows: [['epoch', ticket.epoch], ['updated', stamp(ticket.updatedAt)]] }),
      h('details', { className: 'sa-ticket-disclosure' },
        h('summary', null, t('execution')),
        h(Facts, { t, rows: [
          ['ticketId', h('bdi', null, ticket.id)],
          ['sessionId', ticket.workerSessionId ? h('bdi', null, ticket.workerSessionId) : null],
          ['assignmentId', ticket.assignmentId ? h('bdi', null, ticket.assignmentId) : null],
          ['created', stamp(ticket.createdAt)],
        ] })),
      h('details', { className: 'sa-ticket-disclosure' }, h('summary', null, t('scope')), h('p', { className: 'sa-meta' }, t('scopeSummary'))))
  }

  return function Detail({ t, ticket, back, backLabel, focusHeading, detailView, setDetailView, fresh, showExecution, replyChat }) {
    const base = useId()
    const showCanvas = detailView === 'canvas'
    const workspace = ticket.workspaceLabel || ticket.workspaceId
    return h('section', { className: 'sa-detail sa-ticket-detail', 'aria-labelledby': `${base}-heading` },
      h('header', { className: 'sa-ticket-header' },
        h('div', { className: 'sa-ticket-topline' },
          h('nav', { className: 'sa-ticket-breadcrumb', 'aria-label': t('ticketBreadcrumb') },
            h(Button, { tone: 'quiet', icon: 'back', onClick: back }, backLabel),
            workspace && h('span', { className: 'sa-ticket-crumb' }, h('span', { 'aria-hidden': true }, '/'), h('bdi', null, workspace)),
            h('span', { className: 'sa-ticket-crumb' }, h('span', { 'aria-hidden': true }, '/'),
              h('bdi', { className: 'sa-ticket-ref', title: ticket.id, 'aria-current': 'page' }, ticket.id.slice(0, 11)))),
          showExecution && h(Button, { icon: 'flowGraph', onClick: showExecution }, t('openExecution'))),
        h('div', { className: 'sa-ticket-title' },
          h('h2', { id: `${base}-heading`, ref: focusHeading, tabIndex: -1, dir: 'auto' }, ticket.title), h(Status, { ticket, t }))),
      (ticket.status === 'stopping' || ticket.status === 'blocked' || ticket.error) && h('div', { className: 'sa-ticket-feedback' },
        ticket.status === 'stopping' && h('p', { className: 'sa-info' }, t(ticket.executionUncertain ? 'stoppingUnknownNote' : 'stoppingNote')),
        ticket.status === 'blocked' && h('p', { className: 'sa-info' }, t(ticket.executionUncertain ? 'blockedUnknownNote' : 'blockedNote')),
        ticket.error && h('p', { className: 'sa-info sa-error', dir: 'auto' }, ticket.error)),
      h('nav', { className: 'sa-detail-views', 'aria-label': t('ticketViews') },
        h(Button, { tone: 'quiet', 'aria-pressed': !showCanvas, onClick: () => setDetailView('content') }, t('ticketContent')),
        h(Button, { tone: 'quiet', icon: 'flowGraph', 'aria-pressed': showCanvas, onClick: () => setDetailView('canvas') }, t('flowTitle'))),
      showCanvas ? h(Canvas, { t, id: `${base}-canvas`, ticket, fresh }) : h('div', { className: 'sa-ticket-layout' },
        h('div', { className: 'sa-ticket-reading' },
          ticket.question ? h('section', { className: 'sa-ticket-document sa-ticket-question', 'aria-labelledby': `${base}-question` },
            h('div', { className: 'sa-ticket-section-heading' }, h('h3', { id: `${base}-question` }, t('question')), revision(t, ticket.question.revision)),
            h('p', { className: 'sa-ticket-paper sa-text', dir: 'auto' }, ticket.question.text), replyChat)
            : ticket.candidate ? h('section', { className: 'sa-ticket-document sa-ticket-report', 'aria-labelledby': `${base}-report` },
              h('div', { className: 'sa-ticket-section-heading' }, h('h3', { id: `${base}-report` }, t('report')), revision(t, ticket.candidate.revision)),
              h('div', { className: 'sa-ticket-paper sa-text', dir: 'auto' }, ticket.candidate.report),
              h('div', { className: 'sa-ticket-evidence' }, h('p', { className: 'sa-meta' }, t('reportSource')), h('p', { className: 'sa-meta' }, t('machineEvidence'))))
              : ['queued', 'running'].includes(ticket.status) && h('p', { className: 'sa-ticket-awaiting sa-meta' }, t('awaitingResult')),
          h(Context, { t, id: `${base}-context`, ticket })),
        h(Properties, { t, id: `${base}-properties`, ticket }),
        h(Activity, { t, id: `${base}-activity`, inputs: ticket.inputs, reviews: ticket.reviews })))
  }
}
