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

/** What a failed read reports: the `ForgeError` reason (else `internal`), its message and retry time. */
function readError(error) {
  return {
    code: error instanceof ForgeError ? error.reason : 'internal',
    message: error instanceof Error ? error.message : String(error),
    retryAt: error instanceof ForgeError ? error.retryAt : null,
  }
}

/**
 * One read of `adapter` under `deadline`: `{ result, outcome }` or
 * `{ error }`. The clock's `timeout` makes both deadline signals.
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
  }))
  if (settled.error !== undefined) return settled
  if (!soft.aborted) return { result: settled.result, outcome: readOutcome(settled.result) }
  const warning = { code: 'forge-deadline', message: `${label}: the read stopped at its ${softMs / 1000} s deadline; some data was not read` }
  return { result: { ...settled.result, warnings: [...settled.result.warnings, warning] }, outcome: 'incomplete' }
}

/**
 * Each forge's state for a new store: the replaced store's entry when the
 * forge's inputs are unchanged, else a new one with a new adapter that keeps
 * the last good read as `handover`. Outside the store so that its closures
 * never hold the replaced store.
 */
function carryEntries(forges, previous) {
  return forges.map((spec) => {
    const kept = previous === undefined ? undefined : previous.forgeEntry(spec.id)
    if (kept !== undefined && isDeepStrictEqual(kept.inputs, spec.inputs)) return kept
    // `good`: the last read that returned ({ result, outcome, at, credential, retry });
    // `failure`: the last read's error while it keeps failing; `handover`: the
    // last good read before a save changed the inputs; `reading`: the read in flight.
    return {
      id: spec.id,
      inputs: spec.inputs,
      adapter: spec.create(),
      good: null,
      failure: null,
      handover: kept === undefined ? null : kept.good || kept.handover,
      reading: null,
    }
  })
}

/**
 * The snapshot store over `forges`, `[{ id, inputs, create }]` in order (the
 * first is the primary forge, GitHub): `create()` makes the forge's adapter,
 * and `inputs` are the saved values its read depends on.
 *
 * `previous` is the store a settings save replaced. A forge whose `inputs`
 * equal its entry there keeps that entry: its adapter, its cached read and its
 * failure, so the save reads it no sooner than its cache time says. A forge
 * whose inputs changed gets a new adapter; its last good read is kept only
 * for a full outage. Until this store caches its first build, the replaced
 * store's snapshot is what row lookups read.
 *
 * `clock` gives the time and the deadline signals (`timeout`); `deadline` is
 * `READ_DEADLINE` unless a test passes another.
 */
export function createSnapshotStore({ forges, settings, log: safeLog, previous, clock = systemClock, deadline = READ_DEADLINE }) {
  let lastSnapshot = null
  let inherited = previous === undefined ? null : previous.fallbackSnapshot()
  const entries = carryEntries(forges, previous)

  /** Reads `entry` once at a time; a build that finds a read in flight waits for it. */
  const readEntry = (entry, credential) => {
    if (entry.reading !== null) return entry.reading
    entry.reading = readWithDeadline(entry.adapter, clock, deadline)
      .then((read) => {
        if (read.error !== undefined) {
          entry.failure = read.error
          return
        }
        // A read that lost data to a plugin reload is shown, but read again next time.
        const retry = hasTransientWarnings(read.result)
        entry.good = { result: read.result, outcome: read.outcome, at: clock.now(), credential, retry }
        entry.failure = null
        entry.handover = null
      })
      .finally(() => {
        entry.reading = null
      })
    return entry.reading
  }

  /** This build's part of `entry`; a forge without a credential is skipped and forgets its rows. */
  const plan = (entry, force) => {
    const credential = entry.adapter.credential()
    if (credential === null) {
      Object.assign(entry, { good: null, failure: null, handover: null })
      return { entry, credential, due: false }
    }
    // Rows read with another credential belong to another account.
    if (entry.good !== null && entry.good.credential !== credential) entry.good = null
    if (entry.handover !== null && entry.handover.credential !== credential) entry.handover = null
    const { good } = entry
    const due = force || good === null || entry.failure !== null || good.retry || clock.now() - good.at >= entry.adapter.cacheTtlMs()
    return { entry, credential, due }
  }

  const forgeRead = ({ entry, credential }) => {
    const { adapter, good, failure, handover } = entry
    if (credential === null) return { adapter, outcome: 'skipped', result: null, at: null, error: null }
    if (failure !== null) {
      return {
        adapter,
        outcome: 'failed',
        result: good && good.result,
        at: good ? good.at : handover && handover.at,
        handover: handover && handover.result,
        error: failure,
      }
    }
    return { adapter, outcome: good.outcome, result: good.result, at: good.at, error: null }
  }

  const build = async ({ force = false } = {}) => {
    const startedAt = clock.now()
    const plans = entries.map((entry) => plan(entry, force))
    await Promise.all(plans.filter((part) => part.due).map((part) => readEntry(part.entry, part.credential)))
    const snapshot = composeSnapshot(plans.map(forgeRead), settings, { now: clock.now(), startedAt })
    if (snapshot.status === 'error') safeLog('warn', 'snapshot failed: %s', snapshot.error.message)
    if (snapshot.status === 'ok' || snapshot.status === 'partial') lastSnapshot = snapshot
    return snapshot
  }

  // The composed snapshot is fresh until the soonest forge cache time ends.
  const ttl = () => Math.min(...entries.map((entry) => entry.adapter.cacheTtlMs()))
  const cache = createSnapshotCache(build, ttl, shouldCacheSnapshot, clock.now)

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
