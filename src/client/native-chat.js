import { describeFailure } from './model.js'

const reportPrefix = workspaceId => `SA-REPORT ${workspaceId} -- `
const token = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/u.test(value) && !/\s/u.test(value)

export async function getNativeTarget(getRemote, ticketId, question) {
  const reply = ticketId !== undefined
  const unavailable = reply ? 'replyTargetUnavailable' : 'routerChatUnavailable'
  let result
  try {
    const remote = getRemote()
    const method = reply ? 'replyTarget' : 'openRouter'
    if (typeof remote?.[method] !== 'function') return { failure: { key: unavailable } }
    result = reply ? await remote.replyTarget({ ticketId }) : await remote.openRouter()
  } catch (error) { result = { ok: false, error } }
  const value = result?.value
  if (result?.ok && token(value?.sessionId)) {
    if (reply) {
      // Keep the Host prefix byte for byte, including its trailing separator.
      const command = typeof value.command === 'string' && /^SA-ANSWER (\S+) (\S+) ([1-9]\d*) -- $/u.exec(value.command)
      if (command?.[1] === ticketId && token(command[2]) && command[0] === value.command) {
        if (question && (command[2] !== question.id || command[3] !== String(question.revision))) return { failure: { key: 'replyTargetChanged' } }
        return { value }
      }
    } else if (Array.isArray(value.workspaces) && value.workspaces.every(item => token(item?.id) && typeof item.label === 'string')) {
      const workspaces = [...new Map(value.workspaces.map(({ id, label }) => [id, { id, label: label.trim() || id }])).values()]
      return { value: { sessionId: value.sessionId, workspaces } }
    }
  }
  const failure = describeFailure(result?.error)
  const key = failure.code === 'super-agent/router-reply-unavailable' || (reply && failure.key === 'invalidState') ? 'replyNoLongerWaiting'
    : failure.code === 'super-agent/router-archived' ? 'routerChatArchived'
      : failure.uncertain || failure.key === 'remoteUnavailable' ? unavailable : failure.key
  return { failure: { key, code: failure.code } }
}

export function createNativeNavigation(getService) {
  return {
    begin() { return getService('layout')?.beginNavigation?.() },
    prepare(sessionId) {
      const sessions = getService('sessions')
      const catalog = sessions?.list?.getSnapshot?.()
      // DSH accepts only a known ID. A just-provisioned Router can precede its catalog event.
      if (catalog?.byId && !Object.hasOwn(catalog.byId, sessionId) && !sessions.binding?.(sessionId)) return sessions.refresh?.()
    },
    open(sessionId, prompt, manualMessage) {
      const workspace = getService('uiWorkspace')
      if (typeof workspace?.openSession !== 'function') throw new Error('DSH Session navigation is unavailable')
      // This single native action selects Conversation and retains the exact main-view Session.
      workspace.openSession(sessionId)
      if (!prompt) return 'empty'
      try {
        const binding = getService('sessions')?.binding?.(sessionId)
        const input = getService('conversation')?.input
        if (binding?.sessionId === sessionId) {
          let result
          try { result = input?.requestDraftInitialization?.(binding, { prompt, whenDraftExists: 'keep' }) } catch { /* Fall back to a native composer notice. */ }
          if (result === 'applied') return 'applied'
          // A draft with text, attachments, or pending submission stays unmodified.
          input?.for?.(binding.ctx)?.notify?.('info', manualMessage)
        }
      } catch { /* The workbench already exposed a manual copy path. */ }
      return 'manual'
    },
  }
}

export function createNativeChat({ h, useId, useLayoutEffect, useRef, useState, Button, Notice }) {
  return function NativeChat({ t, getRemote, navigation, ticketId, question, unavailable }) {
    const reply = ticketId !== undefined
    const id = useId()
    const [open, setOpen] = useState(false)
    const [state, setState] = useState({})
    const [workspaceId, setWorkspace] = useState('')
    const [copyStatus, setCopyStatus] = useState(null)
    const request = useRef(null)
    const copyRequest = useRef(null)
    const trigger = useRef(null)
    const heading = useRef(null)
    const prefixInput = useRef(null)
    const target = state.value
    const workspace = target?.workspaces?.find(row => row.id === workspaceId)
    const prefix = reply ? target?.command : workspace ? reportPrefix(workspace.id) : undefined
    const headingKey = reply ? 'replyChat' : 'routerChat'

    useLayoutEffect(() => () => { request.current = null; copyRequest.current = null }, [])
    useLayoutEffect(() => { if (open) heading.current?.focus() }, [open])

    function close() {
      request.current = null
      copyRequest.current = null
      setOpen(false)
      setState({})
      setCopyStatus(null)
      trigger.current?.focus()
    }

    async function load() {
      if (request.current) return
      const attempt = {}
      request.current = attempt
      setState({ loading: true })
      setCopyStatus(null)
      const next = await getNativeTarget(getRemote, ticketId, question)
      if (request.current !== attempt) return
      request.current = null
      const choices = next.value?.workspaces
      if (choices) setWorkspace(prior => choices.some(row => row.id === prior) ? prior : choices.length === 1 ? choices[0].id : '')
      setState(next)
    }

    function toggle() {
      if (unavailable) return
      if (open) return close()
      setOpen(true)
      return load()
    }

    async function copyPrefix() {
      if (!prefix || copyRequest.current) return
      const attempt = {}
      copyRequest.current = attempt
      try {
        await globalThis.navigator.clipboard.writeText(prefix)
        if (copyRequest.current === attempt) setCopyStatus('chatPrefixCopied')
      } catch {
        if (copyRequest.current === attempt) {
          setCopyStatus('chatPrefixCopyFailed')
          prefixInput.current?.focus()
          prefixInput.current?.select()
        }
      } finally { if (copyRequest.current === attempt) copyRequest.current = null }
    }

    async function launch() {
      if (!target || request.current) return
      const attempt = {}
      request.current = attempt
      let next = target
      try {
        // A slow Client catalog refresh or Host lookup cannot supersede later DSH navigation.
        const signal = navigation.begin?.()
        const wait = navigation.prepare?.(target.sessionId)
        if (wait || reply) setState({ value: target, checking: true })
        if (wait) {
          await wait
          if (request.current !== attempt) return
          if (signal?.aborted) { setState({ value: target }); return }
        }
        if (reply) {
          const latest = await getNativeTarget(getRemote, ticketId, question)
          if (request.current !== attempt) return
          if (signal?.aborted) { setState({ value: target }); return }
          if (latest.failure) { setCopyStatus(null); setState(latest); return }
          if (latest.value.sessionId !== target.sessionId || latest.value.command !== target.command) {
            setCopyStatus(null)
            setState({ failure: { key: 'replyTargetChanged' } })
            return
          }
          next = latest.value
        }
        navigation.open(next.sessionId, prefix, prefix ? t(reply ? 'replyChatManual' : 'routerChatManual', { prefix: prefix.trimEnd() }) : undefined)
        if (request.current === attempt) closeAfterLaunch()
      } catch { if (request.current === attempt) setState({ value: target, failure: { key: 'nativeChatOpenFailed' } }) }
      finally { if (request.current === attempt) request.current = null }
    }

    function closeAfterLaunch() {
      // Do not reclaim focus from the native Composer when its panel replaces us.
      copyRequest.current = null
      setState({})
      setCopyStatus(null)
      setOpen(false)
    }

    return h('div', { className: `sa-native-chat sa-native-chat-${reply ? 'reply' : 'report'}` },
      h(Button, { buttonRef: trigger, tone: reply ? '' : 'chat-entry', icon: 'flowBubble', disabled: unavailable || undefined,
        'aria-expanded': open, 'aria-controls': open ? `${id}-handoff` : undefined, onClick: toggle }, t(headingKey)),
      open && h('section', { className: 'sa-chat-handoff', id: `${id}-handoff`, 'aria-labelledby': `${id}-handoff-heading`,
        onKeyDown: event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close() } } },
        h('div', { className: 'sa-chat-handoff-head' },
          h('h3', { id: `${id}-handoff-heading`, ref: heading, tabIndex: -1 }, t(reply ? 'replyChatHeading' : 'routerChatHeading')),
          h(Button, { tone: 'quiet', icon: 'close', onClick: close, 'aria-label': t('closeChatHandoff'), title: t('closeChatHandoff') })),
        state.loading && h('p', { className: 'sa-meta', role: 'status' }, t(reply ? 'replyTargetLoading' : 'routerChatLoading')),
        state.failure && h(Notice, { t, failure: state.failure }),
        !target && !state.loading && state.failure && h(Button, { onClick: load }, t('retryChatLookup')),
        target && h('div', { className: 'sa-chat-handoff-body' },
          !reply && (target.workspaces.length
            ? h('div', { className: 'sa-chat-field' }, h('label', { htmlFor: `${id}-workspace` }, t('workspace')),
              h('select', { id: `${id}-workspace`, value: workspaceId, disabled: state.checking || undefined, onChange: event => {
                copyRequest.current = null
                setCopyStatus(null)
                setWorkspace(event.target.value)
              } },
              h('option', { value: '' }, t('pickWorkspace')), target.workspaces.map(row => h('option', { key: row.id, value: row.id },
                target.workspaces.some(other => other.id !== row.id && other.label === row.label) ? `${row.label} (${row.id})` : row.label))))
            : h('p', { className: 'sa-meta' }, t('routerChatNoWorkspaces'))),
          h('p', { className: 'sa-meta' }, t(reply ? 'replyChatInstructions' : prefix ? 'routerChatInstructions' : 'routerChatPickHelp')),
          prefix && h('div', { className: 'sa-chat-field' },
            h('label', { htmlFor: `${id}-prefix` }, t('chatPrefix')),
            h('div', { className: 'sa-chat-prefix' },
              h('input', { id: `${id}-prefix`, ref: prefixInput, type: 'text', readOnly: true, dir: 'ltr', value: prefix }),
              h(Button, { onClick: copyPrefix }, t('copyChatPrefix')))),
          copyStatus && h('p', { className: 'sa-meta', role: 'status' }, t(copyStatus)),
          h('div', { className: 'sa-chat-handoff-actions' }, h(Button, { tone: 'chat-entry', onClick: launch,
            'aria-busy': state.checking || undefined, 'aria-disabled': state.checking || undefined },
          t(state.checking ? (reply ? 'replyTargetLoading' : 'routerChatOpening')
             : reply ? 'openReplyChat' : prefix || !target.workspaces.length ? 'openRouterChat' : 'openRouterChatOnly'))))))
  }
}
