/**
 * Triage Desk — snapshot cache and cache policy.
 *
 * A single-flight, TTL-bound cache around the snapshot build, plus the rule
 * that decides which built snapshots may be cached. Pure: no Cordis services.
 */

/* -------------------------------------------------------------------------- */
/* Cache                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Settle with `promise`, or reject early when this caller's `signal` aborts.
 * The shared build keeps running for the other readers and the cache.
 */
export function raceAbort(promise, signal) {
  if (signal === undefined || signal === null) return promise
  const abortError = () =>
    signal.reason instanceof Error ? signal.reason : new Error('the snapshot read was cancelled')
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * `build({ force })` makes a snapshot; `force` is true for a forced read.
 * `ttlMs` is a time, or a function of the cached snapshot returning one;
 * `cacheable(snapshot)` decides what is kept; `now` gives the time.
 */
export function createSnapshotCache(build, ttlMs, cacheable, now = Date.now) {
  let state = { at: 0, snapshot: null }
  let inflight = null
  let queuedForce = false
  let retired = false
  const shouldCache = typeof cacheable === 'function' ? cacheable : () => true
  const ttl = () => (typeof ttlMs === 'function' ? ttlMs(state.snapshot) : ttlMs)
  // `signal` cancels only this caller's wait. It is never forwarded into the
  // shared build: one cancelled tool call must not fail every `gh` call of a
  // build that other readers are waiting on (and that then gets cached).
  const read = (force, signal) => {
    // An already-cancelled caller must not start a build nobody waits for.
    if (signal !== undefined && signal !== null && signal.aborted) return raceAbort(Promise.resolve(null), signal)
    const fresh = state.snapshot !== null && now() - state.at < ttl()
    if (!force && fresh) return Promise.resolve(state.snapshot)
    if (inflight !== null) {
      // Keep the forced request instead of silently returning the cached build.
      if (force === true) queuedForce = true
      return raceAbort(inflight, signal)
    }
    inflight = Promise.resolve()
      .then(() => build({ force: force === true }))
      .then((snapshot) => {
        // Do not pin a failure for the whole success TTL: the next request
        // should retry GitHub instead of replaying the error.
        if (shouldCache(snapshot)) state = { at: now(), snapshot }
        return snapshot
      })
      .finally(() => {
        inflight = null
        if (queuedForce && !retired) {
          queuedForce = false
          // Nobody waits for this rebuild: a failure leaves the cache as it
          // was, and the next read builds again.
          read(true).catch(() => {})
        }
      })
    return raceAbort(inflight, signal)
  }
  // A retired cache was replaced by a new one: a forced read queued during its
  // last build is dropped, since no reader will ever see that rebuild.
  const retire = () => {
    retired = true
  }
  return { read, peek: () => state.snapshot, retire }
}

/* -------------------------------------------------------------------------- */
/* Cache policy                                                               */
/* -------------------------------------------------------------------------- */

const TRANSIENT_WARNING_PATTERN = /inactive context|cannot get required service/i

/**
 * True when a partial snapshot failed because the plugin's services were torn
 * down mid-build (a reload), not because GitHub itself failed. Such snapshots
 * must not be cached: a retry after the reload has to reach GitHub again.
 */
export function hasTransientWarnings(snapshot) {
  if (snapshot === null || snapshot === undefined) return false
  const warnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : []
  return warnings.some(
    (entry) => entry !== null && entry !== undefined && TRANSIENT_WARNING_PATTERN.test(String(entry.message || '')),
  )
}

export function shouldCacheSnapshot(snapshot) {
  if (snapshot === null || snapshot === undefined) return false
  if (snapshot.status !== 'ok' && snapshot.status !== 'partial') return false
  if (snapshot.status === 'partial' && hasTransientWarnings(snapshot)) return false
  return true
}
