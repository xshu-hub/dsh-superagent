import { describeFailure } from './model.js'

const EMPTY = { value: null, last: null, failure: null, loading: true, verified: false }
const POLL_MS = 5000
const FRESH_MS = 15000
const denied = new Set(['browserOnly', 'permissionDenied'])

// Visibility, a lost connection, or a hung read must not leave cached data looking live.
export function createSnapshotHook({ useEffect, useRef, useState }) {
  return function useSnapshot({ method, getRemote, validate, unavailable, optional = false, enabled = true }) {
    const [snapshot, setSnapshot] = useState(EMPTY)
    const refresh = useRef(null)
    useEffect(() => {
      if (!enabled) {
        setSnapshot(value => value.verified ? { ...value, verified: false } : value)
        return
      }
      let active = true
      let pending = null
      let expires
      const visible = () => globalThis.document?.visibilityState !== 'hidden'
      const online = () => globalThis.navigator?.onLine !== false
      function invalidate() {
        globalThis.clearTimeout(expires)
        setSnapshot(value => value.verified ? { ...value, verified: false } : value)
      }
      function load(force = false) {
        if (!visible()) return
        if (!online()) {
          invalidate()
          setSnapshot(value => ({ ...value, loading: false, failure: { key: unavailable } }))
          return
        }
        if (pending && !force) return pending
        if (force) setSnapshot(value => ({ ...value, loading: true }))
        const task = Promise.resolve().then(async () => {
          let result
          let unsupported = false
          try {
            const remote = getRemote()
            unsupported = optional && typeof remote?.[method] !== 'function'
            if (!unsupported) result = await remote[method]()
          } catch (error) { result = { ok: false, error } }
          if (!active || pending !== task) return
          globalThis.clearTimeout(expires)
          if (result?.ok && validate(result.value)) {
            const verified = visible() && online()
            setSnapshot({ value: result.value, last: new Date().toISOString(), verified, loading: false, failure: null })
            if (verified) expires = globalThis.setTimeout(invalidate, FRESH_MS)
          } else {
            const prior = describeFailure(result?.error)
            const failure = unsupported || prior.uncertain || (optional && prior.key === 'remoteUnavailable')
              ? { ...prior, key: unavailable } : prior
            setSnapshot(value => denied.has(failure.key) || unsupported
              ? { ...EMPTY, loading: false, failure }
              : { ...value, loading: false, verified: false, failure })
          }
        }).finally(() => { if (pending === task) pending = null })
        pending = task
        return task
      }
      const wake = () => {
        if (!visible()) invalidate()
        else void load(true)
      }
      refresh.current = () => load(true)
      void load()
      const timer = globalThis.setInterval(load, POLL_MS)
      globalThis.document?.addEventListener('visibilitychange', wake)
      globalThis.addEventListener?.('online', wake)
      globalThis.addEventListener?.('offline', wake)
      return () => {
        active = false
        refresh.current = null
        globalThis.clearInterval(timer)
        globalThis.clearTimeout(expires)
        globalThis.document?.removeEventListener('visibilitychange', wake)
        globalThis.removeEventListener?.('online', wake)
        globalThis.removeEventListener?.('offline', wake)
      }
    }, [enabled, getRemote, method, optional, unavailable, validate])
    return { ...snapshot, ready: snapshot.value !== null, refresh: () => refresh.current?.() }
  }
}
