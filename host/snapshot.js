/**
 * Triage Desk — snapshot builds over the configured forges, wired to the
 * cache: each forge's read is cached on that forge's own cache time, the due
 * forges are read at the same time under their own deadline, and the shared
 * layer composes one snapshot (`composeSnapshot`), stale or partial when
 * forges fail. Also looks up cached rows by URL.
 */

import { isDeepStrictEqual } from 'node:util'
import { ForgeError, systemClock } from '../forges/contract.js'
import { composeSnapshot, forgeLabel, readOutcome } from '../snapshot.js'
import { createSnapshotCache, hasTransientWarnings, raceAbort, shouldCacheSnapshot } from './snapshot-cache.js'

/**
 * A forge read's deadline. At `softMs` its signal aborts and what it returns
 * is incomplete; at `softMs + graceMs` the build stops waiting and the forge
 * has failed. Both stay below the agent tool's 60-second timeout.
 */
export const READ_DEADLINE = Object.freeze({ softMs: 45_000, graceMs: 5_000 })

/**
 * What a failed read reports: the `ForgeError` reason (else `internal`), its
 * message and retry time, and `setUp: false` when the adapter says the forge
 * was never set up on this machine (`ForgeError`), which the snapshot counts
 * as not connected while another forge is (`connectedReads` in
 * `../snapshot.js`).
 */
function readError(error) {
  return {
    code: error instanceof ForgeError ? error.reason : 'internal',
    message: error instanceof Error ? error.message : String(error),
    retryAt: error instanceof ForgeError ? error.retryAt : null,
    ...(error instanceof ForgeError && error.setUp === false ? { setUp: false } : {}),
  }
}

/**
 * One read of `adapter` under `deadline`: `{ result, outcome }` or
 * `{ error }`, plus `lingering` (the read, still running) when the hard
 * cutoff stopped the wait. The clock's `timeout` makes both deadline signals.
 */
async function readWithDeadline(adapter, clock, { softMs, graceMs }) {
  const label = forgeLabel(adapter)
  const soft = clock.timeout(softMs)
  const read = Promise.resolve()
    .then(() => adapter.fetch({ signal: soft }))
    .then((result) => ({ result }), (error) => ({ error: readError(error) }))
  // `read` never rejects, so a rejection is the hard cutoff.
  const settled = await raceAbort(read, clock.timeout(softMs + graceMs)).catch(() => ({
    error: { code: 'timeout', message: `${label} did not answer within ${(softMs + graceMs) / 1000} s`, retryAt: null },
    lingering: read,
  }))
  const deadline = `${label}: the read stopped at its ${softMs / 1000} s deadline`
  if (settled.error !== undefined) {
    // A read that fails once its signal aborted failed because of the
    // deadline (GitHub: the gh call it killed), whatever the error says.
    if (soft.aborted && settled.lingering === undefined) return { error: { code: 'timeout', message: deadline, retryAt: null } }
    return settled
  }
  if (!soft.aborted) return { result: settled.result, outcome: readOutcome(settled.result) }
  const warning = { code: 'forge-deadline', message: `${deadline}; some data was not read`, params: { seconds: softMs / 1000 } }
  return { result: { ...settled.result, warnings: [...settled.result.warnings, warning] }, outcome: 'incomplete' }
}

/** The saved values a forge's rows depend on: its `rowInputs`, else all its `inputs`. */
const rowInputsOf = (spec) => (spec.rowInputs === undefined ? spec.inputs : spec.rowInputs)

/** Whether the replaced store's entry `kept` read rows for other row inputs than `spec`'s. */
const rowsChanged = (kept, spec) => kept !== undefined && !isDeepStrictEqual(kept.rowInputs, rowInputsOf(spec))

/**
 * Each forge's state for a new store: the replaced store's entry when the
 * forge's inputs are unchanged, else a new one with a new adapter. The new
 * one keeps the last good read as `handover` only while the row inputs are
 * unchanged, so rows read for other sources or another account are never
 * shown, and keeps a rate limit (a failure with a retry time), which is the
 * account's. Outside the store so that its closures never hold the replaced
 * store.
 */
function carryEntries(forges, previous) {
  return forges.map((spec) => {
    const kept = previous === undefined ? undefined : previous.forgeEntry(spec.id)
    if (kept !== undefined && isDeepStrictEqual(kept.inputs, spec.inputs)) return kept
    // `everRead`: whether a read of this forge ever returned, also before a
    // save replaced its entry, so a forge that worked is never taken for one
    // that was never set up;
    // `good`: the last read that returned ({ result, outcome, at, credential, retry });
    // `failure`: the last read's error while it keeps failing; `handover`: the
    // last good read before a save changed the inputs but not the row inputs;
    // `reading`: the read in flight ({ credential, promise }); `lingering`: a
    // read the hard cutoff stopped waiting for, still running.
    return {
      id: spec.id,
      inputs: spec.inputs,
      rowInputs: rowInputsOf(spec),
      ready: spec.ready || (() => undefined),
      adapter: spec.create(),
      everRead: kept !== undefined && kept.everRead,
      good: null,
      failure: kept !== undefined && kept.failure !== null && kept.failure.retryAt !== null ? kept.failure : null,
      handover: kept === undefined || rowsChanged(kept, spec) ? null : kept.good || kept.handover,
      reading: null,
      lingering: null,
    }
  })
}

/**
 * The snapshot store over `forges`, `[{ id, inputs, rowInputs, create, ready }]` in
 * order (the first is the primary forge, GitHub): `create()` makes the
 * forge's adapter, `ready()` (optional) resolves once its credential can be
 * told (GitCode: the first token lookup), `inputs` are the saved values its read depends on, and
 * `rowInputs` (by default all of `inputs`) the part that decides which rows
 * it returns: the account and the sources, not the cache time or how the
 * forge is reached.
 *
 * `previous` is the store a settings save replaced. A forge whose `inputs`
 * equal its entry there keeps that entry: its adapter, its cached read and its
 * failure, so the save reads it no sooner than its cache time says. A forge
 * whose inputs changed gets a new adapter; its last good read is kept only
 * for a full outage, and only when its row inputs are unchanged. Until this
 * store caches its first build, the replaced store's snapshot is what row
 * lookups read, unless a forge's row inputs changed.
 *
 * `clock` gives the time and the deadline signals (`timeout`); `deadline` is
 * `READ_DEADLINE` unless a test passes another.
 */
export function createSnapshotStore({ forges, settings, log: safeLog, previous, clock = systemClock, deadline = READ_DEADLINE }) {
  let lastSnapshot = null
  const rowsKept = previous !== undefined && !forges.some((spec) => rowsChanged(previous.forgeEntry(spec.id), spec))
  let inherited = rowsKept ? previous.fallbackSnapshot() : null
  const entries = carryEntries(forges, previous)

  /**
   * Reads `entry` once at a time: a build that finds a read for the same
   * credential in flight waits for it; one for another credential waits for
   * it and then reads again.
   */
  const readEntry = (entry, credential) => {
    if (entry.reading !== null) {
      if (entry.reading.credential === credential) return entry.reading.promise
      return entry.reading.promise.then(() => readEntry(entry, credential))
    }
    const promise = readWithDeadline(entry.adapter, clock, deadline)
      .then((read) => {
        if (read.lingering !== undefined) {
          entry.lingering = read.lingering
          void read.lingering.then(() => {
            if (entry.lingering === read.lingering) entry.lingering = null
          })
        }
        if (read.error !== undefined) {
          entry.failure = { ...read.error, credential }
          return
        }
        // A read that lost data to a plugin reload is shown, but read again next time.
        const retry = hasTransientWarnings(read.result)
        entry.good = { result: read.result, outcome: read.outcome, at: clock.now(), credential, retry }
        entry.everRead = true
        entry.failure = null
        entry.handover = null
      })
      .finally(() => {
        entry.reading = null
      })
    entry.reading = { credential, promise }
    return promise
  }

  /** Rows and failures of another credential belong to another account: forgets them. */
  const forgetOtherAccount = (entry, credential) => {
    for (const key of ['good', 'handover', 'failure']) {
      if (entry[key] !== null && entry[key].credential !== credential) entry[key] = null
    }
  }

  /** The failure's retry time, while it is in the future; else null. */
  const waitUntil = (failure) => {
    const at = failure === null || failure.retryAt === null ? NaN : Date.parse(failure.retryAt)
    return at > clock.now() ? at : null
  }

  /**
   * This build's part of `entry`; a forge without a credential is skipped and
   * forgets its rows. A forge is due when its read is missing, expired, lost
   * data to a reload, or failed (a rate limit only once its retry time has
   * passed); `force` reads every forge. A forge whose last read is still
   * running after its cutoff is not read again until that read ends.
   */
  const plan = (entry, force) => {
    const credential = entry.adapter.credential()
    if (credential === null) {
      Object.assign(entry, { good: null, failure: null, handover: null })
      return { entry, credential, due: false }
    }
    forgetOtherAccount(entry, credential)
    const { good, failure } = entry
    let due
    if (entry.lingering !== null) due = false
    else if (force) due = true
    else if (failure !== null) due = waitUntil(failure) === null
    else due = good === null || good.retry || clock.now() - good.at >= entry.adapter.cacheTtlMs()
    return { entry, credential, due }
  }

  /**
   * Until when `snapshot`, composed from `plans`, stays fresh: the soonest end
   * of a connected forge's cache time, counted from its own read; now when
   * one needs reading again at once (a failure without a retry time, data
   * lost to a reload). A forge the snapshot counts as not connected (skipped:
   * no credential, or not set up while another forge is) sets no time: it is
   * tried again with the next build.
   */
  const freshUntil = (plans, snapshot, now) => {
    const connected = ({ entry }) => snapshot.meta.forges[entry.adapter.id].outcome !== 'skipped'
    const ends = plans.filter(connected).map(({ entry }) => {
      // No read for this account yet (one cut off for another still runs): due at once.
      if (entry.failure !== null || entry.good === null) return waitUntil(entry.failure) || now
      if (entry.good.retry) return now
      return entry.good.at + entry.adapter.cacheTtlMs()
    })
    return ends.length === 0 ? now : Math.min(...ends)
  }

  const forgeRead = ({ entry, credential }) => {
    const { adapter, good, failure, handover, everRead } = entry
    if (credential === null) return { adapter, outcome: 'skipped', result: null, at: null, error: null }
    if (failure !== null || good === null) {
      // No read for this account yet: its old read is still running after its cutoff.
      // What the failed read reported (`readError`), without the account it was read for.
      const { credential: _account, ...error } = failure || { code: 'timeout', message: `${forgeLabel(adapter)} is still answering an earlier read`, retryAt: null }
      return {
        adapter,
        outcome: 'failed',
        result: good && good.result,
        at: good ? good.at : handover && handover.at,
        handover: handover && handover.result,
        everRead,
        error,
      }
    }
    return { adapter, outcome: good.outcome, result: good.result, at: good.at, error: null }
  }

  // How long each composed snapshot stays fresh, from when it was built, and
  // the credentials it was built with.
  const freshFor = new WeakMap()
  const builtWith = new WeakMap()
  const credentials = () => entries.map((entry) => entry.adapter.credential())

  const build = async ({ force = false } = {}) => {
    const startedAt = clock.now()
    // Each forge is planned once its own `ready()` resolves, so one forge's
    // credential lookup never holds another forge's read back.
    const plans = await Promise.all(entries.map(async (entry) => {
      await entry.ready()
      const part = plan(entry, force)
      if (part.due) await readEntry(part.entry, part.credential)
      return part
    }))
    // A read joined across a credential switch may have stored the old account's rows.
    for (const part of plans) if (part.credential !== null) forgetOtherAccount(part.entry, part.credential)
    const now = clock.now()
    const snapshot = composeSnapshot(plans.map(forgeRead), settings, { now, startedAt })
    freshFor.set(snapshot, freshUntil(plans, snapshot, now) - now)
    builtWith.set(snapshot, plans.map((part) => part.credential))
    if (snapshot.status === 'error') safeLog('warn', 'snapshot failed: %s', snapshot.error.message)
    if (snapshot.status === 'ok' || snapshot.status === 'partial') lastSnapshot = snapshot
    return snapshot
  }

  // A credential found, switched or removed since the build (a token added
  // while the plugin runs) makes the snapshot stale at once; the rebuild
  // reads only the due forges.
  const freshness = (snapshot) =>
    isDeepStrictEqual(builtWith.get(snapshot), credentials()) ? freshFor.get(snapshot) || 0 : 0
  const cache = createSnapshotCache(build, freshness, shouldCacheSnapshot, clock.now)

  /** The cached snapshot, else the one inherited from `previous`, else null. */
  const fallbackSnapshot = () => {
    const own = cache.peek()
    if (own === null || own === undefined) return inherited
    inherited = null
    return own
  }

  /** Snapshot row for a URL, restricted to the originating group for a batch. */
  const findSnapshotEntry = (url, sectionId) => {
    const snapshot = fallbackSnapshot()
    if (snapshot === null || !Array.isArray(snapshot.sections)) return null
    for (const section of snapshot.sections) {
      if (sectionId && section?.id !== sectionId) continue
      for (const item of (section && section.items) || []) {
        if (item && item.url === url) return { section: section.id, item }
      }
    }
    return null
  }

  /** The state of forge `id`, for the store that replaces this one. */
  const forgeEntry = (id) => entries.find((entry) => entry.id === id)

  return { cache, lastSnapshot: () => lastSnapshot, fallbackSnapshot, findSnapshotEntry, forgeEntry }
}
