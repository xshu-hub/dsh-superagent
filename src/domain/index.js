import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { openStore } from './store.js'

// The domain trusts only validated, authorized Host commands. The browser and
// Worker must not be able to call openDomain or specify their own identities.
export class DomainError extends Error {
  constructor(reason, message) { super(message); this.name = 'DomainError'; this.code = `domain/${reason}` }
}
const fail = (reason, message) => { throw new DomainError(reason, message) }
const MAX = { id: 256, title: 300, text: 16_384, report: 131_072, path: 32_768 }
// Source: prototype src/core/ids.ts. Only the stable discriminator is reused.
const key = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
const id = prefix => `${prefix}-${randomUUID()}`
const running = ['queued', 'running']
const open = ['queued', 'running', 'waiting', 'needs-review', 'blocked']
const inputRanks = { registered: 0, queued: 1, recorded: 2, responded: 3, unknown: -1, canceled: -1 }
const inFlight = state => state === 'registered' || state === 'queued' || state === 'unknown'
const beginAssignment = ticket => { ticket.assignmentId = id('sa-assignment'); ticket.epoch++ }
const publicTicket = ({ workspacePath, uncertain, workerSessionCreated, routerOrigin, ...ticket }) => uncertain ? { ...ticket, executionUncertain: true } : ticket
const binding = ticket => ({
  ticketId: ticket.id, workspaceId: ticket.workspaceId, workspacePath: ticket.workspacePath,
  workerSessionId: ticket.workerSessionId, assignmentId: ticket.assignmentId, epoch: ticket.epoch,
})
const hostBinding = ticket => ({ ...binding(ticket), workerSessionCreated: ticket.workerSessionCreated === true,
  ...(ticket.routerOrigin && { routerOrigin: ticket.routerOrigin, routerSessionId: ticket.routerOrigin.sessionId }),
})

function text(value, field, limit = MAX.text) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) fail('invalid-input', `Invalid ${field}`)
  return value.trim()
}
function positive(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) fail('invalid-input', `Invalid ${field}`)
  return value
}
function token(value, field) { return text(value, field, MAX.id) }
function optionalVersion({ expectedVersion }) { return expectedVersion === undefined ? null : positive(expectedVersion, 'expectedVersion') }
function active(ticket, statuses) {
  if (!statuses.includes(ticket.status)) fail('invalid-state', `Cannot operate on a ${ticket.status} ticket`)
}
function runtimeError(value) {
  const string = value instanceof Error ? value.message : value
  return typeof string === 'string' && string.trim() ? string.slice(0, 1000) : 'Worker result not available'
}

export function openDomain({ path, now = Date.now }) {
  const store = openStore(path)
  const timestamp = () => new Date(now()).toISOString()
  const requireTicket = ticketId => store.get(token(ticketId, 'ticketId')) ?? fail('not-found', 'Ticket does not exist')
  function update(ticket, at = timestamp()) {
    ticket.version++
    ticket.updatedAt = at
    store.save(ticket)
    return publicTicket(ticket)
  }
  function enqueue(ticket, kind, input, priority = 1) {
    store.enqueue({ id: id('sa-effect'), kind, ...binding(ticket), ...(input ? { inputId: input.id, text: input.text } : {}) }, priority)
  }
  function enqueueNotice(ticket, noticeKind, revision, question) {
    if (!ticket.routerOrigin) return
    store.enqueueNotice({
      id: `sa-notice-${key(ticket.id, noticeKind, revision)}`,
      routerSessionId: ticket.routerOrigin.sessionId, ticketId: ticket.id, noticeKind, revision,
      ...(question && { questionId: question.id, text: question.text }),
    })
  }
  function command(operation, requestId, fields, run) {
    const receiptId = token(requestId, 'requestId')
    // All values are normalized scalars in an explicitly ordered tuple. Use a
    // full digest here, rather than the shorter source-derived input identity.
    const fingerprint = createHash('sha256').update(JSON.stringify([operation, ...fields])).digest('hex')
    return store.atomic(() => {
      const receipt = store.receipt(receiptId)
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) fail('idempotency-conflict', 'This request ID already has different content')
        return JSON.parse(receipt.value)
      }
      const result = run(receiptId)
      store.insertReceipt(receiptId, fingerprint, operation, result)
      return result
    })
  }
  function versioned(operation, args, fields, run) {
    const ticketId = token(args.ticketId, 'ticketId')
    const expected = optionalVersion(args)
    return command(operation, args.requestId, [ticketId, expected, ...fields], receiptId => {
      const ticket = requireTicket(ticketId)
      if (expected !== null && ticket.version !== expected) fail('version-conflict', 'Ticket changed; refresh before acting')
      return run(ticket, receiptId)
    })
  }
  function newInput(ticket, requestId, value, priority) {
    const item = { id: `sa-input-${key(ticket.id, requestId)}`, text: value, state: 'registered' }
    ticket.inputs.push(item)
    if (ticket.status !== 'running') ticket.status = 'queued'
    delete ticket.candidate
    delete ticket.question
    enqueue(ticket, 'run', item, priority)
  }
  function invalidateRuns(ticket) {
    const effects = store.ticketEffects(ticket.id, 'run')
    for (const effect of effects) {
      const input = ticket.inputs.find(item => item.id === effect.inputId)
      // Stop/failure can terminate execution, not undo proven admission or response.
      if (input && inFlight(input.state)) input.state = effect.claimed || input.state !== 'registered' ? 'unknown' : 'canceled'
    }
    store.deleteTicketEffects(ticket.id, 'run')
  }
  function verifyAssignment(ticket, { assignmentId, epoch }) {
    if (ticket.assignmentId !== assignmentId || ticket.epoch !== epoch) fail('stale-assignment', 'This execution attempt is no longer current')
  }
  function worker(args, kind, run) {
    return store.atomic(() => {
      const ticket = requireTicket(args.ticketId)
      verifyAssignment(ticket, args)
      const effect = args.effectId === undefined ? undefined : store.effect(token(args.effectId, 'effectId'))
      if (args.effectId !== undefined && (!effect || effect.kind !== kind || !matches(ticket, effect))) fail('stale-assignment', 'This execution effect is no longer current')
      return run(ticket, effect)
    })
  }
  function matches(ticket, effect) {
    return !!ticket && ticket.id === effect.ticketId && ticket.assignmentId === effect.assignmentId && ticket.epoch === effect.epoch
  }
  const effectId = ref => token(typeof ref === 'object' && ref ? ref.id : ref, 'effectId')
  function inputState(ticket, inputId, state) {
    if (!Object.hasOwn(inputRanks, state) || state === 'registered' || state === 'canceled') fail('invalid-input', 'Invalid input receipt state')
    const item = ticket.inputs.find(input => input.id === inputId)
    if (!item) fail('not-found', 'Input does not exist')
    if (item.state === state || item.state === 'canceled') return false
    if (state === 'unknown' ? inputRanks[item.state] >= inputRanks.recorded : inputRanks[state] < inputRanks[item.state]) return false
    item.state = state
    return true
  }
  function setRunning(ticket, recordedInputId) {
    active(ticket, running)
    const newlyRecorded = recordedInputId !== undefined && inputState(ticket, recordedInputId, 'recorded')
    if (ticket.status === 'running' && !newlyRecorded) return publicTicket(ticket)
    ticket.status = 'running'
    return update(ticket)
  }
  function setFailure(ticket, effect, args) {
    const error = runtimeError(args.error)
    if (ticket.status === 'stopping') {
      if (effect?.kind !== 'stop') fail('invalid-state', 'Only the stop effect may report failure while stopping')
      store.deleteEffect(effect.id)
      ticket.uncertain = true
    } else {
      active(ticket, running)
      ticket.status = 'blocked'
      ticket.uncertain = args.uncertain === true
      invalidateRuns(ticket)
    }
    ticket.error = error
    delete ticket.candidate
    delete ticket.question
    return update(ticket)
  }
  function setStopped(ticket) {
    active(ticket, ['stopping'])
    invalidateRuns(ticket)
    store.deleteTicketEffects(ticket.id, 'stop')
    ticket.status = 'stopped'
    delete ticket.error
    delete ticket.uncertain
    return update(ticket)
  }
  function setResult(ticket, effect, args) {
    active(ticket, ['running'])
    if ((args.report === undefined) === (args.question === undefined)) fail('invalid-input', 'Submit either a report or a question')
    const isQuestion = args.question !== undefined
    const value = text(isQuestion ? args.question : args.report, isQuestion ? 'question' : 'report', isQuestion ? MAX.text : MAX.report)
    if (effect) {
      if (effect.inputId) inputState(ticket, effect.inputId, 'responded')
      store.deleteEffect(effect.id)
    }
    delete ticket.error
    delete ticket.uncertain
    delete ticket.candidate
    delete ticket.question
    // A report cannot retire follow-ups already registered on this ticket.
    // Leave the ticket runnable until the last queued input has a result.
    const hadFurtherRuns = store.ticketEffects(ticket.id, 'run').some(row => row.id !== effect?.id)
    if (isQuestion) {
      ticket.status = 'waiting'
      ticket.question = { id: id('sa-question'), revision: ticket.version + 1, text: value }
      enqueueNotice(ticket, 'question', ticket.question.revision, ticket.question)
    } else if (effect && hadFurtherRuns) {
      ticket.status = 'queued'
    } else {
      ticket.status = 'needs-review'
      ticket.candidate = { revision: ticket.version + 1, report: value }
      enqueueNotice(ticket, 'report-ready', ticket.candidate.revision)
    }
    return update(ticket)
  }

  return {
    close: store.close,
    list: () => store.list().map(publicTicket),
    get(ticketId) { const ticket = store.get(token(ticketId, 'ticketId')); return ticket && publicTicket(ticket) },
    getBinding(ticketId) { const ticket = store.get(token(ticketId, 'ticketId')); return ticket && hostBinding(ticket) },
    residentRouter: () => store.resident(),
    reserveRouter() { return store.resident() ?? store.reserveResident(id('sa-router')) },
    sealRouter(sessionId, createdAt) { return store.sealResident(token(sessionId, 'router sessionId'), positive(createdAt, 'router createdAt')) },
    replyTarget(ticketId) {
      const ticket = store.get(token(ticketId, 'ticketId'))
      if (ticket?.status !== 'waiting' || !ticket.question || !ticket.routerOrigin) return undefined
      return { ...hostBinding(ticket), question: { ...ticket.question } }
    },
    activitySources() {
      return store.list().map(({ id, title, routerOrigin, workerSessionId, status, createdAt, updatedAt }) =>
        ({ id, title, ...(routerOrigin && { routerSessionId: routerOrigin.sessionId }), workerSessionId, status, createdAt, updatedAt }))
    },
    // Results and notices commit together. A notice for a question/candidate
    // already superseded while the destination was unavailable is not sent.
    routerNotices() { return store.routerNotices() },
    noticeTarget(notice) {
      const ticket = store.get(notice.ticketId)
      if (ticket?.routerOrigin?.sessionId !== notice.routerSessionId) return undefined
      const current = notice.noticeKind === 'question'
        ? ticket.status === 'waiting' && ticket.question?.id === notice.questionId && ticket.question.revision === notice.revision
        : notice.noticeKind === 'report-ready' ? ticket.status === 'needs-review' && ticket.candidate?.revision === notice.revision
          : notice.noticeKind === 'ticket-queued' && notice.revision === 1
      return current ? hostBinding(ticket) : undefined
    },
    settleNotice(id) { return store.deleteNotice(token(id, 'notice ID')) },
    // Host-only lookup. Replaying a receipt does not authorize the caller.
    getReceipt(requestId) {
      const row = store.receipt(token(requestId, 'requestId'))
      return row && { ticketId: row.ticket_id, operation: row.operation, ticket: JSON.parse(row.value) }
    },
    submit(args) {
      const title = text(args.title, 'title', MAX.title)
      const objective = text(args.objective, 'objective')
      const acceptance = text(args.acceptance, 'acceptance')
      const workspaceId = token(args.workspaceId, 'workspaceId')
      const workspaceLabel = text(args.workspaceLabel ?? workspaceId, 'workspaceLabel', MAX.title)
      const workspacePath = args.workspacePath
      if (typeof workspacePath !== 'string' || workspacePath.length > MAX.path || workspacePath.includes('\0') || !isAbsolute(workspacePath)) fail('invalid-input', 'Workspace path must be absolute')
      const requestedSession = args.workerSessionId === undefined ? null : token(args.workerSessionId, 'workerSessionId')
      let origin
      if (args.routerOrigin !== undefined) {
        const { sessionId, createdAt, requestSeq, messageId } = args.routerOrigin ?? {}
        if (!Number.isSafeInteger(requestSeq) || requestSeq < 0) fail('invalid-input', 'Invalid Router source position')
        origin = { sessionId: token(sessionId, 'Router session ID'), createdAt: positive(createdAt, 'Router Session creation time'),
          requestSeq, messageId: token(messageId, 'Router message ID') }
      }
      const fields = [title, objective, acceptance, workspaceId, workspaceLabel, workspacePath, requestedSession]
      if (origin) fields.push(origin.sessionId, origin.createdAt, origin.requestSeq, origin.messageId)
      return command('submit', args.requestId, fields, () => {
        if (requestedSession && store.hasSession(requestedSession)) fail('invalid-state', 'Worker session is already reserved')
        const at = timestamp()
        const ticket = { id: id('sa'), title, objective, acceptance, workspaceId, workspaceLabel, workspacePath,
          status: 'queued', version: 1, createdAt: at, updatedAt: at, workerSessionId: requestedSession ?? id('sa-worker'), epoch: 0, inputs: [] }
        if (origin) ticket.routerOrigin = origin
        beginAssignment(ticket)
        store.insert(ticket)
        enqueue(ticket, 'run', undefined, 0)
        if (origin?.sessionId === store.resident()?.sessionId) enqueueNotice(ticket, 'ticket-queued', 1)
        return publicTicket(ticket)
      })
    },
    input(args) {
      const value = text(args.text, 'input')
      return versioned('input', args, [value], (ticket, requestId) => {
        active(ticket, ['queued', 'running', 'needs-review'])
        newInput(ticket, requestId, value)
        return update(ticket)
      })
    },
    answer(args) {
      const target = token(args.questionId, 'questionId')
      const revision = positive(args.questionRevision, 'questionRevision')
      const value = text(args.text, 'answer')
      const sessionId = args.routerSessionId === undefined ? undefined : token(args.routerSessionId, 'Router session ID')
      const fields = [target, revision, value]
      if (sessionId !== undefined) fields.push(sessionId)
      return store.atomic(() => {
        // Verify the origin before disclosing any idempotent receipt as well.
        if (sessionId !== undefined && requireTicket(args.ticketId).routerOrigin?.sessionId !== sessionId) {
          fail('not-found', 'Question is not available in this conversation')
        }
        return versioned('answer', args, fields, (ticket, requestId) => {
          if (ticket.question?.id !== target || ticket.question.revision !== revision) fail('version-conflict', 'Question changed; refresh before answering')
          active(ticket, ['waiting'])
          newInput(ticket, requestId, value, 0)
          return update(ticket)
        })
      })
    },
    review(args) {
      const revision = positive(args.candidateRevision, 'candidateRevision')
      const decision = args.decision === 'approve' ? 'accept' : args.decision === 'return' ? 'reject' : args.decision
      if (decision !== 'accept' && decision !== 'reject') fail('invalid-input', 'Invalid review decision')
      const note = args.text === undefined || (typeof args.text === 'string' && !args.text.trim()) ? null : text(args.text, 'review note')
      return versioned('review', args, [revision, decision, note], (ticket, requestId) => {
        if (ticket.candidate?.revision !== revision) fail('version-conflict', 'Candidate changed; refresh before reviewing')
        active(ticket, ['needs-review'])
        if (store.ticketEffects(ticket.id, 'run').length) fail('invalid-state', 'Pending work prevents candidate review')
        const decidedAt = timestamp()
        ticket.reviews ??= []
        ticket.reviews.push({
          candidateRevision: revision, decision: decision === 'accept' ? 'approved' : 'changes-requested',
          ...(note === null ? {} : { note }), decidedAt,
        })
        if (decision === 'accept') ticket.status = 'completed'
        else newInput(ticket, requestId, note ?? '请按照该工单的验收条件修改报告，再提交新版本。')
        return update(ticket, decidedAt)
      })
    },
    stop(args) {
      return versioned('stop', args, [], ticket => {
        if (ticket.status === 'stopping' && store.ticketEffects(ticket.id, 'stop').length) return publicTicket(ticket)
        active(ticket, [...open, 'stopping'])
        invalidateRuns(ticket)
        delete ticket.question
        delete ticket.candidate
        delete ticket.error
        ticket.status = 'stopping'
        enqueue(ticket, 'stop')
        return update(ticket)
      })
    },
    retry(args) {
      return versioned('retry', args, [], ticket => {
        active(ticket, ['stopped', 'blocked'])
        if (ticket.uncertain) fail('invalid-state', 'Confirm that the old execution stopped before retrying')
        invalidateRuns(ticket)
        delete ticket.error
        delete ticket.candidate
        delete ticket.question
        beginAssignment(ticket)
        ticket.status = 'queued'
        enqueue(ticket, 'run', undefined, 0)
        return update(ticket)
      })
    },
    nextEffect({ excludeIds = [], kind } = {}) {
      const exclude = new Set(excludeIds)
      return store.effects().find(effect => {
        if (exclude.has(effect.id) || (kind && effect.kind !== kind)) return false
        const ticket = store.get(effect.ticketId)
        return matches(ticket, effect) && (effect.kind === 'stop' ? ticket.status === 'stopping' : running.includes(ticket.status))
      })
    },
    claimEffect(ref) {
      return store.atomic(() => {
        const effect = store.effect(effectId(ref))
        if (!effect) return undefined
        const ticket = store.get(effect.ticketId)
        if (!matches(ticket, effect)) return undefined
        if (effect.kind === 'run' && (!running.includes(ticket.status) || store.ticketEffects(ticket.id, 'run')[0]?.id !== effect.id)) return undefined
        if (effect.kind === 'stop' && ticket.status !== 'stopping') return undefined
        const firstClaim = store.claim(effect.id, timestamp())
        return { ...store.effect(effect.id), firstClaim }
      })
    },
    markWorkerBound(args) {
      token(args.effectId, 'effectId')
      return worker(args, 'run', ticket => {
        active(ticket, running)
        if (!ticket.workerSessionCreated) {
          ticket.workerSessionCreated = true
          store.save(ticket)
        }
        return hostBinding(ticket)
      })
    },
    onRunning(args) {
      return worker(args, 'run', (ticket, effect) => {
        if (args.recorded !== true) return setRunning(ticket)
        if (!effect?.claimed || store.ticketEffects(ticket.id, 'run')[0]?.id !== effect.id) fail('stale-assignment', 'This execution effect is not the active claimed run')
        if (args.inputId !== undefined && args.inputId !== effect.inputId) fail('stale-assignment', 'This effect does not own the input')
        return setRunning(ticket, effect.inputId)
      })
    },
    onResult(args) { return worker(args, 'run', (ticket, effect) => setResult(ticket, effect, args)) },
    onFailure(args) {
      return worker(args, args.effectId && store.effect(effectId(args.effectId))?.kind === 'stop' ? 'stop' : 'run', (ticket, effect) => setFailure(ticket, effect, args))
    },
    onStopped(args) { return worker(args, 'stop', setStopped) },
    onInputSettled(args) {
      return worker(args, 'run', (ticket, effect) => {
        active(ticket, [...running, 'waiting', 'needs-review'])
        const inputId = token(args.inputId, 'inputId')
        if (effect && effect.inputId !== inputId) fail('stale-assignment', 'This effect does not own the input')
        return inputState(ticket, inputId, args.state) ? update(ticket) : publicTicket(ticket)
      })
    },
    settleEffect(ref, outcome) {
      return store.atomic(() => {
        const effect = store.effect(effectId(ref))
        if (!effect) return false
        const ticket = requireTicket(effect.ticketId)
        verifyAssignment(ticket, effect)
        if (effect.kind === 'stop' && outcome?.status !== 'stopped' && outcome?.status !== 'failure') fail('invalid-state', 'A stop requires an observed settlement or an explicit failure')
        switch (outcome?.status) {
          case undefined: break
          case 'running': setRunning(ticket); break
          case 'stopped':
            if (effect.kind !== 'stop') fail('invalid-state', 'Not a stop effect')
            setStopped(ticket); break
          case 'failure': setFailure(ticket, effect, outcome); break
          case 'delivered':
            if (!effect.inputId) fail('invalid-state', 'Not an input effect')
            active(ticket, running)
            if (inputState(ticket, effect.inputId, outcome.state ?? 'queued')) update(ticket)
            break
          case 'result': setResult(ticket, effect, outcome); break
          default: fail('invalid-input', 'Invalid effect settlement')
        }
        store.deleteEffect(effect.id)
        return true
      })
    },
  }
}
