/** Pure mappers from Ticket lanes, display statuses, stages, Reports, and Decisions to UI status indicators. */
import type { DecisionOutcome, TicketRow, TicketStage, TicketSummary } from './api.ts'
import { valueLabel, type T } from './text.ts'
import type { DotState, IconName, TagTone } from './controls.tsx'

export interface Mark { label: string; tone: TagTone; dot: DotState; icon: IconName }

export function ticketMark(t: T, ticket: TicketStage & Pick<TicketSummary, 'ended'>): Mark {
  switch (ticket.stage) {
    case 'ended': return { label: valueLabel(t, 'outcome', ticket.ended?.outcome), tone: 'neutral', dot: 'idle', icon: 'stop' }
    case 'person': {
      const action = ticket.action
      const icon: IconName = action === 'review' ? 'review' : action === 'failed' ? 'alert' : action === 'blocked' ? 'blocked'
        : action === 'delivery' ? 'inbox' : 'ask'
      return {
        label: t(`stage.${action}`),
        tone: action === 'review' ? 'success' : action === 'failed' ? 'danger' : 'warning',
        dot: action === 'review' ? 'done' : action === 'failed' ? 'error' : 'warning',
        icon,
      }
    }
    case 'working': return { label: t('stage.working'), tone: 'info', dot: 'ongoing', icon: 'running' }
    default: return { label: t('stage.idle'), tone: 'neutral', dot: 'idle', icon: 'clock' }
  }
}

/** Maps a ticket's `displayStatus` and `activity.spinning` flag to a crisp status badge mark (spinning only while actively turning). */
export function displayStatusMark(t: T, ticket: Pick<TicketRow, 'displayStatus' | 'activity' | 'ended'>): Mark {
  const { displayStatus, activity } = ticket
  if (activity.spinning) {
    return {
      label: valueLabel(t, 'displayStatus', displayStatus),
      tone: 'info',
      dot: 'ongoing',
      icon: 'running',
    }
  }
  switch (displayStatus) {
    case 'starting':
      return { label: t('displayStatus.starting'), tone: 'neutral', dot: 'idle', icon: 'clock' }
    case 'needs_input':
      return { label: t('displayStatus.needs_input'), tone: 'warning', dot: 'warning', icon: 'ask' }
    case 'blocked':
      return { label: t('displayStatus.blocked'), tone: 'danger', dot: 'error', icon: 'blocked' }
    case 'failed':
    case 'delivery_failed':
      return { label: t(`displayStatus.${displayStatus}`), tone: 'danger', dot: 'error', icon: 'alert' }
    case 'awaiting_review':
      return { label: t('displayStatus.awaiting_review'), tone: 'success', dot: 'done', icon: 'review' }
    case 'idle':
      return { label: t('displayStatus.idle'), tone: 'success', dot: 'done', icon: 'review' }
    default:
      return {
        label: valueLabel(t, 'outcome', ticket.ended?.outcome ?? displayStatus),
        tone: displayStatus === 'completed' || displayStatus === 'merged' ? 'success' : 'neutral',
        dot: displayStatus === 'completed' || displayStatus === 'merged' ? 'done' : 'idle',
        icon: displayStatus === 'completed' || displayStatus === 'merged' ? 'decision' : 'stop',
      }
  }
}

export const reportDot = (report: string | undefined): DotState => report === 'failed' ? 'error'
  : report === 'blocked' || report === 'waiting' ? 'warning' : report === 'ready' ? 'done' : 'ongoing'

const DECISION_MARKS: Record<DecisionOutcome, Omit<Mark, 'label'>> = {
  accept: { dot: 'done', icon: 'decision', tone: 'success' }, reopen: { dot: 'done', icon: 'refresh', tone: 'success' },
  stop: { dot: 'idle', icon: 'stop', tone: 'danger' }, ignore: { dot: 'idle', icon: 'dismiss', tone: 'neutral' },
  unavailable: { dot: 'warning', icon: 'alert', tone: 'warning' }, wouldAccept: { dot: 'idle', icon: 'dismiss', tone: 'warning' },
}
export function decisionMark(t: T, outcome: DecisionOutcome): Mark {
  return { ...DECISION_MARKS[outcome], label: outcome === 'wouldAccept' ? t('wouldAccept') : valueLabel(t, 'decision', outcome) }
}
