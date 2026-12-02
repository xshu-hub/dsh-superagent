/**
 * Context-free UI primitives styled with `--dsw-alias-*` tokens.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

const ICON_PATHS = {
  memory: 'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
  'chevron-left': 'M15 5l-7 7 7 7',
  'chevron-right': 'M9 5l7 7-7 7',
  'chevron-down': 'M5 9l7 7 7-7',
  'chevron-up': 'M5 15l7-7 7 7',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  question: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  shield: 'M12 3l7 3v6c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z',
  decision: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5',
  message: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-5 4V6a1 1 0 0 1 1-1z',
  inbox: 'M4 13l2.5-8h11l2.5 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
  hash: 'M10 4L8 20M16 4l-2 16M5 9h15M4 15h15',
  close: 'M6 6l12 12M18 6L6 18',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  session: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
  stop: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5h5v5h-5z',
  dismiss: 'M4 4l16 16M9.9 5.2A9 9 0 0 1 21 12a12 12 0 0 1-2.4 3.2M6.3 6.4A12 12 0 0 0 3 12c2 4 5.5 6 9 6 1.4 0 2.7-.3 3.9-.9',
  review: 'M9 4h6v3H9zM7 5H5v15h14V5h-2M9 13l2 2 4-4',
  ask: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01',
  running: 'M12 3a9 9 0 1 0 9 9',
  blocked: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  queue: 'M4 6h16M4 12h16M4 18h10',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  'list-todo': 'M3.5 5.5l1.5 1.5 3-3M11 6h9M3.5 12l1.5 1.5 3-3M11 12h9M4 18h16',
  filter: 'M3 5h18M6 12h12M10 19h4',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2H19.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
  maximize: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  bot: 'M12 3v3M7 8h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3zM9.5 13h.01M14.5 13h.01',
  board: 'M4 5h4v14H4zM10 5h4v10h-4zM16 5h4v12h-4z',
  panel: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM15 5v14',
  spark: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  cpu: 'M9 9h6v6H9zM4 9h2M4 15h2M18 9h2M18 15h2M9 4v2M15 4v2M9 18v2M15 18v2M6 6h12v12H6z',
} as const satisfies Record<string, string>
export type IconName = keyof typeof ICON_PATHS
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>
}

type ButtonProps = { variant?: 'primary' | 'ghost' | 'outline'; size?: 'md' | 'sm'; icon?: ReactNode; className?: string }
  & ButtonHTMLAttributes<HTMLButtonElement>
export function Button({ variant = 'ghost', size = 'md', icon, className, children, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={cx('dt-btn', `dt-btn-${variant}`, `dt-btn-${size}`, className)} {...rest}>
    {icon !== undefined && <span className="dt-btn-icon">{icon}</span>}{children}
  </button>
}

export type TagTone = 'outline' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'
export function Tag({ tone = 'outline', title, children }: { tone?: TagTone; title?: string; children: ReactNode }) {
  return <span className="dt-tag" data-tone={tone} title={title}>{children}</span>
}

export type DotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'
export function StateDot({ state, className }: { state: DotState; className?: string }) {
  if (state === 'ongoing') {
    return <svg className={cx('dt-spinner', className)} data-state="ongoing" width={14} height={14} viewBox="0 0 24 24" aria-hidden="true">
      <g><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="12" r="9.5" /></g>
    </svg>
  }
  return <span className={cx('dt-state-dot', className)} data-state={state} aria-hidden="true" />
}
export function Dot({ state, label }: { state: DotState; label?: string }) {
  const dot = <StateDot className="dt-dot" state={state} />
  return label ? <span className="dt-dot-wrap" title={label} role="img" aria-label={label}>{dot}</span> : dot
}

export function DisclosureRow({ icon, title, open, onToggle, collapsedContent, children }: {
  icon: ReactNode; title: ReactNode; open: boolean; onToggle: () => void; collapsedContent?: ReactNode; children?: ReactNode
}) {
  return <div className="dt-disclosure" data-open={open || undefined}>
    <div className="dt-disclosure-row" role="button" tabIndex={0} aria-expanded={open} data-disclosure-row onClick={onToggle}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onToggle() } }}>
      <span className="dt-disclosure-lead">
        <span className="dt-disclosure-icon">{icon}</span>
        <span className="dt-disclosure-chevron"><Icon name={open ? 'chevron-up' : 'chevron-down'} /></span>
      </span>
      <span className="dt-disclosure-title">{title}</span>
      {!open && collapsedContent}
    </div>
    {open && children}
  </div>
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
function trapTab(event: globalThis.KeyboardEvent, dialog: HTMLElement) {
  const items = [...dialog.querySelectorAll<HTMLElement>('*')].filter(element => element.matches(FOCUSABLE))
  const first = items[0], last = items.at(-1), active = document.activeElement
  const target = event.shiftKey ? last : first
  if (!target || !dialog.contains(active) || active === dialog || active === (event.shiftKey ? first : last)) {
    event.preventDefault()
    target?.focus()
  }
}
/** Accessible modal dialog with focus trapping, Escape/backdrop dismissal, and focus restoration. */
export function Modal({ open, onClose, title, closeLabel, description, footer, className, children }: {
  open: boolean; onClose: () => void; title: string; closeLabel: string; description?: string; footer?: ReactNode; className?: string
  children?: ReactNode
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    dialog.current?.focus()
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close.current()
      else if (event.key === 'Tab' && dialog.current) trapTab(event, dialog.current)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown); opener?.focus() }
  }, [open])
  if (!open) return null
  return createPortal(<div className="dt-modal-root" role="presentation">
    <div className="dt-modal-mask" aria-hidden="true" onClick={onClose} />
    <div ref={dialog} className={cx('dt-modal', className)} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="dt-modal-header">
        <h2>{title}</h2>
        <button type="button" className="dt-modal-close" aria-label={closeLabel} onClick={onClose}><Icon name="close" size={14} /></button>
      </div>
      {description && <p className="dt-modal-description">{description}</p>}
      {children !== undefined && <div className="dt-modal-body">{children}</div>}
      {footer !== undefined && <div className="dt-modal-footer">{footer}</div>}
    </div>
  </div>, document.body)
}

/** Portaled tooltip trigger supporting hover, keyboard focus, and touch toggle. */
export function InfoTip({ text, icon = 'question', warn }: { text: string; icon?: IconName; warn?: boolean }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const bubble = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const target = anchor.current, element = bubble.current
    if (!open || !target || !element) return
    const margin = 12, gap = 8
    const a = target.getBoundingClientRect(), b = element.getBoundingClientRect()
    const above = a.top - gap - b.height >= margin
    element.style.left = `${Math.max(margin, Math.min(a.left + a.width / 2 - b.width / 2, window.innerWidth - margin - b.width))}px`
    element.style.top = `${above ? a.top - gap - b.height : a.bottom + gap}px`
    element.style.visibility = 'visible'
  }, [open])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close) }
  }, [open])
  return <>
    <button ref={anchor} type="button" className={warn ? 'dt-info dt-info-warn' : 'dt-info'} aria-label={text}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onBlur={() => setOpen(false)}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setOpen(true) }}
      onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}
      onPointerUp={event => { if (event.pointerType === 'touch') setOpen(!open) }}
      onClick={event => { if (event.detail > 0 && (event.nativeEvent as PointerEvent).pointerType !== 'touch') setOpen(false) }}>
      <Icon name={icon} size={14} />
    </button>
    {open && createPortal(<span ref={bubble} role="tooltip" className="dt-tooltip" style={{ visibility: 'hidden' }}>{text}</span>,
      document.body)}
  </>
}

/** Multica-aligned SVG status geometry (`viewBox="0 0 14 14"`, pie-wedge progress inside outer ring). */
export type KanbanStatusKey = 'todo' | 'in_progress' | 'in_review' | 'blocked' | 'done'

function piePath(progress: number): string {
  const cx = 7, cy = 7, r = 3.5
  const angle = 2 * Math.PI * progress
  const endX = cx + r * Math.sin(angle)
  const endY = cy - r * Math.cos(angle)
  const largeArc = progress > 0.5 ? 1 : 0
  return `M${cx},${cy} L${cx},${cy - r} A${r},${r} 0 ${largeArc},1 ${endX.toFixed(2)},${endY.toFixed(2)} Z`
}

export function StatusIcon({ status, size = 14 }: { status: KanbanStatusKey; size?: number }) {
  return <svg className="dt-status-icon" data-status={status} width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <circle cx={7} cy={7} r={6} stroke="currentColor" strokeWidth={1.5} />
    {status === 'in_progress' && <path d={piePath(0.5)} fill="currentColor" />}
    {status === 'in_review' && <path d={piePath(0.75)} fill="currentColor" />}
    {status === 'done' && <>
      <circle cx={7} cy={7} r={6} fill="currentColor" />
      <path d="M10.95 4.25a.85.85 0 0 1 0 1.2l-5 5a.85.85 0 0 1-1.2 0l-2-2a.85.85 0 0 1 1.2-1.2L5.35 8.65l4.4-4.4a.85.85 0 0 1 1.2 0Z" fill="#ffffff" />
    </>}
    {status === 'blocked' && <line x1={4.53} y1={4.53} x2={9.47} y2={9.47} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />}
  </svg>
}

/** Multica-aligned 3-bar severity / urgent interrupt badge (`viewBox="0 0 16 16"`). */
export type CardPriorityLevel = 'urgent' | 'high' | 'medium'

export function PriorityIcon({ priority, size = 14 }: { priority: CardPriorityLevel; size?: number }) {
  if (priority === 'urgent') {
    return <svg className="dt-priority-icon" data-priority="urgent" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x={2} y={2} width={12} height={12} rx={3} fill="currentColor" />
      <line x1={8} y1={5} x2={8} y2={8.6} stroke="#ffffff" strokeWidth={1.7} strokeLinecap="round" />
      <circle cx={8} cy={11} r={0.95} fill="#ffffff" />
    </svg>
  }
  const filled = priority === 'high' ? 3 : 2
  const heights = [6, 9, 12]
  return <svg className="dt-priority-icon" data-priority={priority} width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    {heights.map((height, index) => <rect key={height} x={2 + index * 4.25} y={14 - height} width={3.5} height={height} rx={1}
      opacity={index < filled ? 1 : 0.3} />)}
  </svg>
}

const AVATAR_TONES = ['amber', 'indigo', 'emerald', 'slate'] as const

function hashTone(seed: string): (typeof AVATAR_TONES)[number] {
  let sum = 0
  for (let index = 0; index < seed.length; index++) sum = (sum * 31 + seed.charCodeAt(index)) | 0
  return AVATAR_TONES[Math.abs(sum) % AVATAR_TONES.length]!
}

/** Circular agent avatar badge modeled after Multica's `ActorAvatar`. */
export function AgentAvatar({ seed, size = 18 }: { seed: string; size?: number }) {
  const tone = hashTone(seed)
  const glyph = seed.trim().replace(/^[^a-zA-Z0-9\u4e00-\u9fa5]+/, '').slice(0, 1).toUpperCase()
  return <span className="dt-agent-avatar" data-tone={tone} style={{ width: size, height: size }} aria-hidden="true">
    {glyph && tone === 'indigo' ? <span>{glyph}</span> : <Icon name={tone === 'amber' ? 'spark' : 'bot'} size={Math.max(10, size - 6)} />}
  </span>
}

/** Overlapping circular avatar stack (`-space-x-1.5`) with `+N` overflow badge for active agents. */
export function AgentAvatarStack({ seeds, size = 18, max = 3 }: { seeds: readonly string[]; size?: number; max?: number }) {
  const visible = seeds.slice(0, max)
  const extra = seeds.length - visible.length
  return <span className="dt-avatar-stack" aria-hidden="true">
    {visible.map((seed, index) => <span key={`${seed}-${index}`} className="dt-avatar-ring">
      <AgentAvatar seed={seed} size={size} />
    </span>)}
    {extra > 0 && <span className="dt-avatar-more">+{extra}</span>}
  </span>
}

/** Single-line activity label with subtle sweeping highlight while an agent is actively running. */
export function ShimmerText({ active = true, children }: { active?: boolean; children: string }) {
  return <span className={active ? 'dt-shimmer dt-shimmer-active' : 'dt-shimmer'}>{children}</span>
}
