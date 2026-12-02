/** Context-aware UI widgets: timestamps, Markdown rendering, and DSH Session navigation buttons. */
import { Fragment, type ReactNode } from 'react'
import type { SetupProblem } from '../setup.ts'
import { Button, Icon, StateDot, type DotState, type IconName } from './controls.tsx'
import { inlines, markdownBlocks, type Inline } from './markdown.ts'
import { usePanel } from './provider.tsx'
import { errorText, fullTime, readableMarkers, setupText, when } from './text.ts'

const external = { target: '_blank', rel: 'noopener noreferrer' } as const

export function When({ at }: { at: string | undefined }) {
  const { t } = usePanel()
  return <time dateTime={at} title={fullTime(at, t('lang'))}>{when(at, t('lang'))}</time>
}

export function SetupMessage({ problem, lead }: { problem: Pick<SetupProblem, 'code' | 'values'>; lead?: boolean }) {
  const { t } = usePanel()
  const text = setupText(t, problem)
  return <>
    {lead ? t('setupProblem', { detail: text }) : text}
    {problem.values.output && <span className="dt-detail dt-mono dt-clamp">{problem.values.output}</span>}
  </>
}

export function Hint({ children }: { children: ReactNode }) { return <p className="dt-hint">{children}</p> }

export function LabelValue({ label, value }: { label: string; value: ReactNode }) {
  return <span className="dt-lv"><span className="dt-lv-label">{label}</span> <span className="dt-lv-value">{value}</span></span>
}

export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="dt-kv">{rows.map(([key, value], index) => <div key={index}
    style={{ display: 'contents' }}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
}

function Inlines({ parts }: { parts: Inline[] }) {
  return <>{parts.map((part, index) => part.kind === 'bold' ? <strong key={index}>{part.text}</strong>
    : part.kind === 'code' ? <code key={index} className="dt-code">{part.text}</code>
    : part.kind === 'link' ? <a key={index} className="dt-inline-link" href={part.url} title={part.url} {...external}>{part.text}</a>
    : <Fragment key={index}>{part.text}</Fragment>)}</>
}

/** Renders a safe Markdown subset (headings, lists, paragraphs, bold, inline code, links) without interpreting raw HTML. */
export function MarkdownLite({ text }: { text: string }) {
  const { t } = usePanel()
  return <div className="dt-md">{markdownBlocks(readableMarkers(t, text)).map((block, index) => {
    if (block.kind !== 'list') return <p key={index} className={block.kind === 'heading' ? 'dt-md-heading' : undefined}><Inlines
      parts={inlines(block.text)} /></p>
    const items = block.items.map((item, at) => <li key={at}><Inlines parts={inlines(item)} /></li>)
    return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>
  })}</div>
}

export function SessionButton({ sessionId, label, icon = 'session',
  variant = 'ghost' }: { sessionId: string; label?: string; icon?: IconName; variant?: 'primary' | 'ghost' | 'outline' }) {
  const { t, openSession, notify } = usePanel()
  return <Button variant={variant} size="sm" title={icon === 'session' ? t('workerChatHint') : undefined} icon={<Icon name={icon} size={14} />}
    onClick={() => { openSession(sessionId).catch(error => notify(errorText(error))) }}>{label ?? t('openSession')}</Button>
}

export function StageMark({ state, icon, label }: { state: DotState; icon: IconName; label: string }) {
  return <span className="dt-stage" data-state={state}>{state === 'ongoing' ? <StateDot state="ongoing" /> : <Icon name={icon}
    size={14} />}{label}</span>
}

export function LoadState({ error, loading }: { error?: Error | undefined; loading: boolean }) {
  const { t } = usePanel()
  if (error) return <p className="dt-error" role="alert">{error.message}</p>
  return loading ? <Hint>{t('loading')}</Hint> : null
}
