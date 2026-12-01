const ACTIVE = new Set(['queued', 'running', 'stopping'])
const ATTENTION = new Set(['waiting', 'needs-review', 'blocked'])
const ENDED = new Set(['completed', 'stopped'])
export const statuses = ['queued', 'running', 'waiting', 'needs-review', 'completed', 'stopping', 'stopped', 'blocked']
const mainViews = ['attention', 'active', 'ended']

export function ticketNavigation(tickets, selectedView) {
  const counts = { attention: 0, active: 0, ended: 0, other: 0, tickets: tickets.length }
  for (const ticket of tickets) counts[groupFor(ticket)]++
  const views = [...mainViews, ...(counts.other || selectedView === 'other' ? ['other'] : []), 'tickets']
  return views.map(key => ({ key, count: counts[key] }))
}

export function groupFor(ticket) {
  if (ATTENTION.has(ticket.status) || (ticket.status === 'stopping' && ticket.executionUncertain === true)) return 'attention'
  if (ACTIVE.has(ticket.status)) return 'active'
  if (ENDED.has(ticket.status)) return 'ended'
  return 'other'
}

export function filterTickets(tickets, { search = '', workspace = '', status = '', group = '' } = {}) {
  const query = search.trim().toLocaleLowerCase()
  return tickets.filter(ticket =>
    (!workspace || ticket.workspaceId === workspace) && (!status || ticket.status === status)
    && (!group || groupFor(ticket) === group)
    && (!query || [ticket.id, ticket.title, ticket.objective].some(value => String(value ?? '').toLocaleLowerCase().includes(query))),
  ).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(a.id).localeCompare(String(b.id)))
}

export function describeFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const keys = {
    'domain/version-conflict': 'versionConflict', 'domain/idempotency-conflict': 'idConflict',
    'domain/invalid-state': 'invalidState', 'domain/stale-assignment': 'versionConflict',
    'domain/not-found': 'notFound', 'domain/invalid-input': 'invalidInput',
    'super-agent/browser-only': 'browserOnly', 'super-agent/workspace-unavailable': 'workspaceUnavailable',
    'remote-access/denied': 'permissionDenied', 'gateway/definition-unavailable': 'remoteUnavailable',
    'super-agent/unavailable': 'remoteUnavailable',
    'gateway/no-endpoint': 'remoteUnavailable', 'gateway/input-invalid': 'invalidInput',
  }
  const key = Object.hasOwn(keys, code) ? keys[code] : 'operationUnknown'
  return { key, code, uncertain: key === 'operationUnknown', refresh: ['versionConflict', 'invalidState', 'notFound'].includes(key) }
}

export function returnTargets(ids, active) {
  const index = ids.indexOf(active)
  return index < 0 ? [active] : [active, ...ids.slice(index + 1), ...ids.slice(0, index).reverse()]
}
