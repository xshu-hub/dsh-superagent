/** Browser plugin entry point registering the sidebar icon and read-only Kanban board panel. */
import { useCallback, useEffect, useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { openKnownSession, SessionNavigationError } from '../navigation.ts'
import { App } from './app.tsx'
import { en, zh } from './locales.ts'
import type { T } from './text.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'

interface WorkspaceItem { workspaceId: string; path: string; sessionIds: readonly string[] }
interface MemoryNavigation {
  useWorkspaces<R>(select: (state: {items: readonly WorkspaceItem[]}) => R): R
  useSessions<R>(select: (state: SessionListState) => R): R
}

type ClientContext = Context & { sessions: ISessions }
const NS = 'dshSuperagent'
const PANEL_ID = 'dsh-superagent' as MainPanelId

function HammerIcon({ size }: SidebarPanelIconOwnerProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M6 3.5h9l3.5 1.75v2.5L15 9.5H6a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z" /><path d="M10 9.5v10.25a1.75 1.75 0 0 0 3.5 0V9.5" /><path d="M10 15.5h3.5" />
  </svg>
}

/** Mounted panel wrapper; cancels any pending Session navigation when a new one starts or the panel unmounts. */
function Mounted({ ctx, t, useWorkspaces, useSessions }: { ctx: ClientContext; t: T } & MemoryNavigation) {
  const workspaces = useWorkspaces(state => state.items)
  const session = useSessions(state => Object.values(state.byId).find(s => 'mainView' in s.retainedBy && s.retainedBy.mainView)?.id)
  const currentWorkspace = workspaces.find(w => session && w.sessionIds.includes(session))?.workspaceId
  const pending = useRef<AbortController>(undefined)
  useEffect(() => () => { pending.current?.abort() }, [])
  const openSession = useCallback(async (id: string) => {
    pending.current?.abort()
    const request = new AbortController(); pending.current = request
    try {
      await openKnownSession(ctx.sessions, id as SessionId, target => { ctx.uiWorkspace.openSession(target) }, request.signal)
    } catch (error) {
      if (error instanceof SessionNavigationError) throw new Error(t(error.code === 'not-ready' ? 'sessionListNotReady' : 'sessionNotListed'))
      throw error
    }
  }, [ctx, t])
  return <App t={t} openSession={openSession} currentWorkspace={currentWorkspace} workspaces={workspaces} />
}

export const inject = ['slots', 'locale', 'sessions', 'uiWorkspace']
/** Registers the read-only Kanban board panel and its sidebar icon. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-superagent: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: () => ({}) },
    props => <Mounted ctx={ctx} t={props.t} useWorkspaces={props.useWorkspaces} useSessions={props.useSessions} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 10, label: () => t('panel'), locale: NS }, HammerIcon))
}
