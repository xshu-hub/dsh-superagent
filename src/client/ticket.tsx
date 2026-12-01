/** Read-only two-column Ticket detail page: main prompt/deliverable/timeline stream + right-hand inspector rail. */
import { useState, type ReactNode } from 'react'
import { ApiError, usePoll, type TicketPageView } from './api.ts'
import { BackgroundTasksSection, TelemetryCard, TimelineFeed, WorkspaceChangesSection } from './board.tsx'
import { DisclosureRow, Icon, Tag, type IconName } from './controls.tsx'
import { decisionMark, displayStatusMark } from './marks.ts'
import { usePanel } from './provider.tsx'
import { ThreadChip } from './rows.tsx'
import { actorName, localized, readableMarkers, reasonLabel, valueLabel, when } from './text.ts'
import { Hint, KeyValues, LabelValue, LoadState, MarkdownLite, PageHead, Section, SessionButton, StageMark, When } from './widgets.tsx'

function Details({ icon, title, open = false, children }: { icon: IconName; title: ReactNode; open?: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open)
  return <DisclosureRow icon={<Icon name={icon} />} title={title} open={shown} onToggle={() => setShown(!shown)}>
    <div className="dt-disclosure-body">{children}</div>
  </DisclosureRow>
}

function MandateDetails({ ticket, actor }: { ticket: TicketPageView; actor: string }) {
  const { t } = usePanel()
  const { mandate, decision } = ticket
  const fact = (item: TicketPageView['basis']['facts'][number]): string => {
    if (item.name === 'legacyAuthority') return valueLabel(t, 'legacy', item.value)
    if (item.name === 'mode' || item.name === 'addressed') return valueLabel(t, item.name, item.value)
    if (item.name === 'admission') return valueLabel(t, 'admissionCell', item.value)
    if (item.name === 'rules') return item.value.map(rule => rule.name).join(t('listSeparator'))
    return item.name === 'sender' ? item.value : t('yes')
  }
  const { legacy } = ticket.basis
  const facts = ticket.basis.facts.filter(item => !(item.name === 'sender' && item.value === actor))
  const direction = decision?.direction
  const rows: [string, ReactNode][] = [
    [t('ticketId'), <span className="dt-mono">{ticket.id}</span>],
    ...(decision ? [[t('term.decision'), <div className="dt-kv-stack">
      <span>{decisionMark(t, decision.outcome).label}</span>
      <Hint>{reasonLabel(t, decision.reason)}</Hint>
      {decision.rules.map(rule => <Hint key={rule.id}>{t(rule.matched ? 'ruleMatched' : 'ruleUnmatched', { rule: rule.name,
        reason: rule.reason })}</Hint>)}
      {direction && <Hint>{t('directionLine', { intent: t(direction.implementation_requested ? 'intentYes' : 'intentNo'),
        basis: valueLabel(t, 'targetBasis', direction.target_basis),
        design: t(direction.requires_design_decision ? 'designNeeded' : 'designNotNeeded') })} {t('directionEvidence',
          { evidence: direction.evidence })}</Hint>}
    </div>] as [string, ReactNode]] : []),
    [t('term.scope'), legacy ? t('legacyScopeShort') : mandate.scope || t('empty')],
    ...facts.map((item): [string, string] => [valueLabel(t, 'basis', item.name), fact(item)]),
    ...(legacy ? [] : [[t('policyVersion'), <span className="dt-mono">{mandate.policyVersion.slice(0, 8)}</span>] as [string, ReactNode]]),
  ]
  return <Section title={t('mandateDetails')} icon="shield">
    <KeyValues rows={rows} />
  </Section>
}

const receiptLabels = { historical: 'receiptHistorical', pending: 'receiptQueued', received: 'receiptReceived', sent: 'receiptSent', dropped: 'receiptDropped' } as const

export function TicketPage({ id }: { id: string }) {
  const { t, call } = usePanel()
  const { data, error } = usePoll(() => call('GET tickets/:id', { id }), [id], 4000)
  if (!data) {
    return <>
      <PageHead title={t('term.ticket')} />
      {error instanceof ApiError && error.missing ? <Hint>{t('ticketNotFound')}</Hint> : <LoadState error={error} loading />}
    </>
  }

  const mark = displayStatusMark(t, data)
  const actor = actorName(t, data.mandate.actor)
  const undelivered = data.inputs.filter(input => !input.delivered)
  const failedText = /^(?:\w+Error|Error)\b[:：]/.test(data.summary)
  const halted = data.stage === 'person' && (data.action === 'blocked' || data.action === 'failed')
  const failed = data.stage === 'person' && data.action === 'failed'
  const ended = data.ended && (() => {
    const outcome = valueLabel(t, 'outcome', data.ended.outcome)
    const reason = reasonLabel(t, data.ended.reason)
    const time = when(data.ended.at, t('lang'))
    return reason ? t('endedAt', { time, outcome, reason }) : t('endedAtShort', { time, outcome })
  })()

  return <>
    <PageHead title={<><span className="dt-detail-num">SA-{data.number}</span> {data.title}</>}>
      {data.routerSessionId && <SessionButton variant="outline" icon="message" sessionId={data.routerSessionId} label={t('openRouterChat')} />}
      {data.sessionId && <SessionButton variant="outline" sessionId={data.sessionId} />}
    </PageHead>
    {error && <LoadState error={error} loading={false} />}
    <div className="dt-row-meta dt-status-line">
      <StageMark state={mark.dot} icon={mark.icon} label={mark.label} />
      <Tag tone="outline">{t(`lane.${data.lane}`)}</Tag>
      <LabelValue label={t('ticketMandateLabel')} value={valueLabel(t, 'strength', data.mandate.strength)} />
      <LabelValue label={t('ticketActorLabel')} value={`${valueLabel(t, 'source', data.mandate.actor.source)} · ${actor}`} />
      <LabelValue label={t('ticketUpdatedLabel')} value={when(data.updatedAt, t('lang'))} />
    </div>
    {ended && <Hint>{ended}</Hint>}

    <div className="dt-detail-grid">
      <div className="dt-detail-main">
        {data.routerAvailability && data.routerAvailability !== 'active' && <p className="dt-banner">{t(data.routerAvailability)}</p>}
        {data.attention && <div className="dt-banner">
          <span className="dt-banner-label">{t('attentionPrefix')}</span>
          <MarkdownLite text={data.attention.question} />
            {data.answerSession &&
              <SessionButton variant="outline" icon="message" sessionId={data.answerSession} label={t('answerInRouter')} />}
        </div>}
        {halted && data.summary && <p className={`dt-banner${failed ? ' dt-danger' : ''}${failedText ? ' dt-mono' : ''}`}>
          <span className="dt-banner-label">{t(failed ? 'failedPrefix' : 'blockedPrefix')}</span>{data.summary}
        </p>}
        {data.deliveryError && <p className="dt-banner dt-danger dt-mono">
          <span className="dt-banner-label">{t('deliveryFailedPrefix')}</span>{data.deliveryError}
        </p>}

        {!!data.receipts?.length && <div className="dt-card-surface">
          <Section title={t('routerReceipts')} icon="message">
            {data.receipts.map(receipt => <p key={receipt.id}><strong>{t(receiptLabels[receipt.phase])}</strong> · {receipt.text}</p>)}
          </Section>
        </div>}
        {data.originPrompt && <div className="dt-card-surface">
          <Section title={t('originPromptTitle')} icon="message">
            <MarkdownLite text={data.originPrompt} />
          </Section>
        </div>}

        {!halted && data.summary && <div className="dt-card-surface">
          <Section title={t('peekSummary')} icon="review">
            <MarkdownLite text={data.summary} />
          </Section>
        </div>}

        {undelivered.length > 0 && <div className="dt-card-surface">
          <Section title={t('undeliveredInputs')} count={undelivered.length} icon="inbox">
            <Hint>{t('inputRetryHint')}</Hint>
            <ul className="dt-plain-list">
              {undelivered.map(item => <li key={item.id} className="dt-row-meta">
                <span>{valueLabel(t, 'input', item.kind)}</span>
                {item.kind === 'trigger' && item.trigger && <span>{readableMarkers(t, item.trigger.preview)}</span>}
                <When at={item.at} />
              </li>)}
            </ul>
          </Section>
        </div>}

        <div className="dt-card-surface">
          <Section title={t('timelineTitle')} count={data.timeline.length} icon="clock">
            <TimelineFeed detail={data} />
          </Section>
        </div>
      </div>

      <aside className="dt-detail-rail">
        <div className="dt-card-surface">
          <Section title={t('telemetryTitle')} icon="cpu">
            <TelemetryCard detail={data} />
          </Section>
        </div>

        <div className="dt-card-surface">
          <Section title={t('workspaceTitle')} icon="branch">
            <WorkspaceChangesSection detail={data} />
          </Section>
        </div>

        <div className="dt-card-surface">
          <Section title={t('inspectorTab.tasks')} icon="session">
            <BackgroundTasksSection detail={data} />
          </Section>
        </div>

        {data.threads.length > 0 && <div className="dt-card-surface">
          <Section title={t('subscribedThreads')} count={data.threads.length} icon="message">
            <div className="dt-peek-chips">
              {data.threads.map(thread => <span key={thread.key} className="dt-row-meta">
                <ThreadChip thread={thread} />
                {thread.context && <Tag tone="quiet" title={t('contextOnlyHint')}>{t('contextOnly')}</Tag>}
              </span>)}
            </div>
          </Section>
        </div>}

        <div className="dt-card-surface">
          <MandateDetails ticket={data} actor={actor} />
          {data.environment.length > 0 && <div className="dt-details">
            <Details icon="settings" title={t('term.environment')}>
              <table className="dt-table"><tbody>{data.environment.map(variable => <tr key={variable.key} title={localized(t,
                variable.description)}>
                <td className="dt-mono">{variable.key}</td><td className="dt-mono">{variable.value || <span
                  className="dt-hint">{t('empty')}</span>}</td>
              </tr>)}</tbody></table>
            </Details>
          </div>}
        </div>
      </aside>
    </div>
  </>
}
