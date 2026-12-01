/** Source message link resolution and candidate card assembly for Router Sessions. */
import type { Candidate, Ticket, Trigger } from '../core/index.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import { triggerMessage } from '../executor/dsh.ts'
import { relatedTickets, ticketCard, ticketsByNumber, triggerCard } from './cards.ts'
import type { Store } from './store.ts'

export interface LinkHost {
  readonly store: Pick<Store, 'settings' | 'triggers' | 'threads' | 'tickets'>
  workspaces?(): readonly { id: string; path: string; title: string }[]
  readonly sources: Pick<SourceRegistry, 'repliesTo' | 'find'>
}

/** Resolves a trigger's external message URL when present. */
export async function sourceLink(_host: LinkHost, trigger: Trigger): Promise<{ source_url?: string; source_url_read?: string }> {
  return trigger.url ? { source_url: trigger.url } : {}
}

export function repliedTo({ store, sources }: { store: Pick<Store, 'triggers'>; sources: Pick<SourceRegistry, 'repliesTo'> },
  trigger: Trigger): Trigger | undefined {
  const parent = sources.repliesTo(trigger)
  return parent === undefined ? undefined : store.triggers.get(parent)
}
/** Finds tickets subscribed to threads referenced in `trigger.text` (such as `dsh:<session>`) that are not already in `known`. */
function referencedTickets(host: LinkHost, trigger: Trigger, known: readonly Ticket[]): Ticket[] {
  const threads = (trigger.text.match(/\bdsh:[^\s"'`,;)\]]+|https?:\/\/[^\s)>\]]+|(?<![\w/])#\d+\b/g) ?? [])
    .flatMap(reference => host.sources.find(reference).threads)
  const ids = new Set(threads.flatMap(thread => host.store.threads.get(thread)?.subscriptions ?? []))
  for (const ticket of known) ids.delete(ticket.id)
  return [...ids].flatMap(id => host.store.tickets.get(id) ?? []).slice(0, 4)
}
/** Builds a Router Session's candidate card with routing metadata, handback history, and related or referenced tickets. */
export async function candidateCard(host: LinkHost, candidate: Candidate) {
  const primary = candidate.triggers.at(-1)!
  const settings = host.store.settings()
  const delivered = host.store.triggers.disposition(primary.id)?.fanout ?? []
  const boardRefs = primary.individuallyRouted ? [...primary.text.matchAll(/\bSA-(\d+)\b/gi)] : []
  const ordered = boardRefs.length ? ticketsByNumber(host.store.tickets.list()) : []
  const named = boardRefs.slice(0, 12).map(([ref, n]) => ({ ref, ticket_id: ordered[Number(n) - 1]?.id ?? null }))
  const referenced = referencedTickets(host, primary, candidate.tickets)
  const handedBack = candidate.triggers.flatMap(trigger => (host.store.triggers.disposition(trigger.id)?.handbacks ?? [])
    .map(item => ({ trigger_id: trigger.id, ticket_id: item.ticketId, reason: item.reason })))
  const others = candidate.triggers.filter(trigger => trigger.id !== primary.id)
  return { ...triggerMessage(primary, await sourceLink(host, primary), undefined, repliedTo(host, primary)), strength: candidate.strength,
    ...(primary.individuallyRouted ? { source_workspace_id: primary.meta.workspaceId, workspaces: host.workspaces?.() ?? [] } : {}),
    ...(named.length ? { named_tickets: named } : {}),
    mode: settings.eval.mode, ...others.length ? { batch: others.map(trigger => triggerCard(trigger)) } : {},
    ...handedBack.length ? { handed_back: handedBack } : {}, ...relatedTickets(candidate.tickets),
    ...(delivered.length ? { delivered_to: delivered } : {}), ...(referenced.length ? { referenced_tickets: referenced.map(ticketCard) } : {}),
    next_action: candidate.strength === 'explicit' ? 'Route with orchestrator_route (accept, attach, stop or ignore) and reply concisely in chat.'
      : 'Ignore it with orchestrator_route if the card shows it touches no enabled rule; else assess it with orchestrator_eval, orchestrator_eval_read, then orchestrator_eval_decide.' }
}
