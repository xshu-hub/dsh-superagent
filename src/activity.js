import { createHash } from 'node:crypto'

const MAX_STREAMS = 16
const MAX_NATIVE = 384
const MAX_POINTS = 32
const ROUTER = 'superagent-router'
const WORKER = 'superagent-worker'
const routes = new Map([['superagent_create_report_ticket', 'dispatch']])
const nameOf = header => header?.id
const boundId = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const opaque = id => createHash('sha256').update(id).digest('hex').slice(0, 32)
const compare = (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)
const toIso = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined

function cleanHeader(header, id) {
  return nameOf(header) === id && header?.isSeeded === false && header.parentSession === undefined
    && header.origin === undefined && (!header.delegationDepth || header.delegationDepth === 0)
}

function receiptId(message) {
  const content = message?.content
  if (message?.isError || content?.length !== 1 || content[0].type !== 'text'
    || typeof content[0].text !== 'string' || content[0].text.length > 1024) return undefined
  try {
    const receipt = JSON.parse(content[0].text)
    return receipt?.status === 'queued' && boundId(receipt.ticketId) ? receipt.ticketId : undefined
  } catch { return undefined }
}

/** Only allowlisted metadata crosses this boundary: no prompt, report, reasoning, tool args or path. */
export function projectNative({ id, role, header, events, live, partial, incompleteTail }, allowedTickets) {
  if (role === 'worker' && header.agentPreset !== WORKER) return undefined
  let selected = header.agentPreset
  let admitted = role === 'worker' || selected === ROUTER
  let current
  const turns = new Map()
  const notices = new Map()
  const calls = new Map()
  function point(event, kind, suffix = '') {
    const at = toIso(event.time)
    if (at && Number.isSafeInteger(event.seq)) {
      return { id: `${opaque(id)}:${String(event.seq).padStart(16, '0')}${suffix}`, at, role, kind }
    }
  }
  function notice(event, message) {
    const source = message?.source
    if (source?.kind !== 'dsh-superagent-notice' || !allowedTickets.has(source.ticketId)) return
    const kind = source.noticeKind === 'question' ? 'question-notified' : source.noticeKind === 'report-ready' ? 'report-notified'
      : source.noticeKind === 'answer-queued' ? 'reply-confirmed' : source.noticeKind === 'answer-rejected' ? 'request-rejected' : null
    const key = message.id
    if (kind && boundId(key) && !notices.has(key)) {
      const item = point(event, kind, `:notice:${notices.size}`)
      if (item) notices.set(key, { ticketId: source.ticketId, points: [item] })
    }
  }
  for (const event of events) {
    const d = event.data ?? {}
    if (role === 'router' && event.type === 'agent-preset/selected') {
      selected = d.agentPreset
      admitted ||= selected === ROUTER
    }
    if (selected !== (role === 'router' ? ROUTER : WORKER)) continue
    let turn = turns.get(d.turn)
    if (event.type === 'turn/start') {
      turn = { turn: d.turn, points: [] }
      turns.set(d.turn, turn)
      current = turn
      turn.points.push(point(event, 'turn-started'))
    } else if (event.type === 'turn/end' && turn) {
      turn.points.push(point(event, d.reason?.kind === 'completed' ? 'turn-completed' : 'turn-interrupted'))
      turn.ended = true
    } else if (role === 'router' && event.type === 'tool/call' && turn && routes.has(d.name) && boundId(d.callId)) {
      const verb = routes.get(d.name)
      calls.set(d.callId, { verb, turn })
      turn.points.push(point(event, `${verb}-requested`))
    } else if (role === 'router' && event.type === 'tool/result' && turn) {
      const call = calls.get(d.message?.toolCallId)
      if (call?.turn !== turn) continue
      const ticketId = receiptId(d.message)
      if (allowedTickets.has(ticketId)) {
        turn.ticketId = ticketId
        turn.points.push(point(event, `${call.verb}-confirmed`))
      } else if (d.error || d.message?.isError) turn.points.push(point(event, 'request-rejected'))
    } else if (role === 'router') {
      if (event.type === 'agent/inbox/spliced') for (const message of d.inserted ?? []) notice(event, message)
      if (event.type === 'user/message' || event.type === 'assistant/message') notice(event, d.message ?? d)
    }
  }
  if (!admitted && !partial) return undefined
  // An unclosed cold tail is unknown, not proof that a model is still running.
  const state = incompleteTail || (!current && partial) ? 'unknown'
    : current && !current.ended ? (live ? 'running' : 'unknown') : 'idle'
  return { turns: [...turns.values()], notices: [...notices.values()], state, active: current && !current.ended ? current : undefined }
}

export function createActivity(ctx, listSources, residentId) {
  let pending
  let memo
  async function readTrace(id, role, signal) {
    const live = ctx.sessions.get(id)
    if (live && cleanHeader(live.header, id) && live.inheritedEventCount === 0) {
      const start = Math.max(0, live.seq - MAX_NATIVE)
      const agent = ctx.agents.get(id)
      return { id, role, header: live.header, events: live.snapshotEvents(start, live.seq),
        live: agent?.session === live && agent.status === 'running' && (role !== 'router' || ctx.agentPresets.presetForSession(live) === ROUTER), partial: start > 0 }
    }
    const stat = await ctx.sessionPersistence.stat(id, { signal })
    if (!stat) return undefined
    if (!cleanHeader(stat.header, id) || stat.formatStatus === 'migration-required' || (stat.sizeBytes ?? 0) > 16 * 1024 * 1024) return { unavailable: true }
    const start = Number.isSafeInteger(stat.eventCount) ? Math.max(0, stat.eventCount - MAX_NATIVE) : 0
    const handle = await ctx.sessionPersistence.open(id, 'read', { signal })
    try {
      signal.throwIfAborted()
      if (!cleanHeader(handle.header, id) || handle.id !== id || handle.access !== 'read' || handle.inheritedEventCount !== 0) return { unavailable: true }
      const { events } = await handle.read(start, MAX_NATIVE, { signal })
      signal.throwIfAborted()
      if (!Array.isArray(events) || events.length > MAX_NATIVE || events.some((event, i) => event.seq !== start + i)) return { unavailable: true }
      const incompleteTail = !Number.isSafeInteger(stat.eventCount) && events.length === MAX_NATIVE
      return { id, role, header: handle.header, events, live: false, partial: start > 0 || incompleteTail, incompleteTail }
    } finally { void Promise.resolve().then(() => handle.close()).catch(() => {}) }
  }

  async function gather(signal) {
    const tickets = [...listSources()].sort(compare)
    const streams = new Map()
    const inputs = new Map()
    const allowed = new Map()
    let limited = tickets.length > MAX_STREAMS
    for (const ticket of tickets.slice(0, MAX_STREAMS)) {
      streams.set(ticket.id, { id: ticket.id, ticketId: ticket.id, title: ticket.title, updatedAt: ticket.updatedAt,
        roles: { router: 'unknown', worker: 'unknown' }, events: [] })
      if (boundId(ticket.workerSessionId)) inputs.set(ticket.workerSessionId, { role: 'worker', ticket })
      if (boundId(ticket.routerSessionId)) {
        inputs.set(ticket.routerSessionId, { role: 'router' })
        if (!allowed.has(ticket.routerSessionId)) allowed.set(ticket.routerSessionId, new Set())
        allowed.get(ticket.routerSessionId).add(ticket.id)
      }
    }
    // Include a live Router that is evaluating a request before a ticket even exists.
    const liveRouters = ctx.sessions.list().filter(s => cleanHeader(s.header, s.id) && s.inheritedEventCount === 0
      && (!residentId || s.id === residentId()) && ctx.agentPresets.presetForSession(s) === ROUTER).slice(-MAX_STREAMS)
    for (const session of liveRouters) if (!inputs.has(session.id)) inputs.set(session.id, { role: 'router' })
    const queue = [...inputs]
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, async () => {
      while (queue.length && !signal.aborted) {
        const [id, { role, ticket }] = queue.shift()
        try {
          const native = await readTrace(id, role, signal)
          if (!native) continue
          if (native.unavailable) { limited = true; continue }
          if (native.partial) limited = true
          const trace = projectNative(native, allowed.get(id) ?? new Set())
          if (!trace) continue
          if (role === 'worker') {
            const stream = streams.get(ticket.id)
            stream.roles.worker = trace.state === 'running' && ticket.status !== 'running' ? 'unknown' : trace.state
            for (const turn of trace.turns) stream.events.push(...turn.points.filter(Boolean))
          } else {
            for (const ticketId of allowed.get(id) ?? []) streams.get(ticketId).roles.router = trace.state === 'running' && trace.active?.ticketId !== ticketId ? 'idle' : trace.state
            const unmatched = []
            for (const group of [...trace.turns, ...trace.notices]) {
              const stream = streams.get(group.ticketId)
              if (stream) stream.events.push(...group.points.filter(Boolean))
              else unmatched.push(...group.points.filter(Boolean))
            }
            if (unmatched.length && (!residentId || id === residentId())) {
              const unlinked = `router:${opaque(id)}`
              streams.set(unlinked, { id: unlinked, updatedAt: unmatched.reduce((v, point) => point.at > v ? point.at : v, ''),
                roles: { router: trace.active?.ticketId ? 'idle' : trace.state, worker: 'unknown' }, events: unmatched })
            }
          }
        } catch { limited = true }
      }
    }))
    const ordered = []
    for (const stream of streams.values()) {
      if (!stream.events.length) continue
      stream.events.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      stream.updatedAt = stream.events[0].at
      if (stream.events.length > MAX_POINTS) limited = true
      stream.events = stream.events.slice(0, MAX_POINTS)
      ordered.push(stream)
    }
    ordered.sort(compare)
    if (ordered.length > MAX_STREAMS) limited = true
    return { streams: ordered.slice(0, MAX_STREAMS), limited }
  }

  return function activity() {
    if (memo && Date.now() < memo.expires) return Promise.resolve(memo.value)
    if (pending) return pending
    const signal = AbortSignal.timeout(1500)
    const work = Promise.resolve().then(() => gather(signal))
    // A reader ignoring its signal must not hold the browser or spawn a new pile of reads on every poll.
    const result = new Promise(resolve => signal.addEventListener('abort', () => resolve({ streams: [], limited: true }), { once: true }))
    const current = Promise.race([work, result]).then(value => {
      memo = { value, expires: Date.now() + 800 }
      return value
    })
    pending = current
    void work.finally(() => { if (pending === current) pending = undefined }).catch(() => {})
    return current
  }
}
