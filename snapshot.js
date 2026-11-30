/**
 * Triage Desk — the shared snapshot layer: classifies the facts the forge
 * adapters read and wraps the sections in the snapshot contract the Client
 * half and the `triage_desk` tool read. Nothing here knows how a forge is
 * read; that is the adapter's (`forges/contract.js`). Which forges are read
 * when, and under which deadline, is the host's (`host/snapshot.js`).
 */

import { classifyForges, SECTION_IDS } from './classify.js'

/** The `settings` block a snapshot reports: the saved settings it was built for. */
export function snapshotSettings(adapter, settings) {
  return {
    ...adapter.settingsSummary(),
    refreshSeconds: settings.refreshSeconds,
    requireGreenChecks: settings.requireGreenChecks,
    includeBotReviews: settings.includeBotReviews,
  }
}

/**
 * The outcome of a read that returned: `incomplete` when data failed to load
 * (any warning but a coverage limit), else `complete`.
 * @param {import('./forges/contract.js').ForgeResult} result
 */
export function readOutcome(result) {
  return result.warnings.some((warning) => warning.kind !== 'limit') ? 'incomplete' : 'complete'
}

/**
 * Build a snapshot from one read of `adapter`. A `ForgeError` from the read
 * propagates; failures the adapter could work around are its warnings.
 * `signal` cancels the read; `clock` gives the time.
 */
export async function buildSnapshot(adapter, settings, { signal, clock }) {
  const startedAt = clock.now()
  const result = await adapter.fetch({ signal })
  const now = clock.now()
  return composeSnapshot([{ adapter, outcome: readOutcome(result), result, at: now, error: null }], settings, { now, startedAt })
}

/**
 * One forge's part of a build.
 * @typedef {object} ForgeRead
 * @property {import('./forges/contract.js').ForgeAdapter} adapter
 * @property {'skipped' | 'complete' | 'incomplete' | 'failed'} outcome
 * @property {import('./forges/contract.js').ForgeResult | null} result  the rows to show: this
 *   read, or for a failed forge its last good read for the same account and settings
 * @property {import('./forges/contract.js').ForgeResult | null} [outage]  rows to show only when
 *   every connected forge failed (the last good read from before a save changed the
 *   forge's settings); `result` when absent
 * @property {number | null} at  when `result` was read, in milliseconds
 * @property {{ code: string, message: string, retryAt?: string | null } | null} error
 *   why the read failed; `code` is the `ForgeError` reason, or `internal`
 */

/**
 * The snapshot of one build over `reads`, one per configured forge. The first
 * read is the primary forge's (GitHub's): the top-level `user`, `orgs`,
 * `settings`, `error` and `meta.calls`/`meta.rateLimit` are its, and
 * `meta.forges[id]` reports every forge.
 *
 * The status: `ok` when every connected forge is complete; `partial` when one
 * is incomplete, or failed while another has rows; on a full outage (every
 * connected forge failed) `stale` with the rows of the last good reads, else
 * `error`.
 * @param {ForgeRead[]} reads
 * @param {{ now: number, startedAt: number }} times
 */
export function composeSnapshot(reads, settings, { now, startedAt }) {
  const connected = reads.filter((read) => read.outcome !== 'skipped')
  const outage = connected.every((read) => read.outcome === 'failed')
  if (!outage) {
    const failed = connected.filter((read) => read.outcome === 'failed').map((read) => ({
      code: read.error.code,
      message: `${forgeLabel(read.adapter)}: refresh failed${read.result === null ? '' : ', showing its previous rows'}: ${read.error.message}`,
      forge: read.adapter.id,
    }))
    const snapshot = assemble(reads, settings, { now, startedAt, live: true })
    const partial = connected.some((read) => read.outcome !== 'complete')
    return { ...snapshot, status: partial ? 'partial' : 'ok', warnings: [...snapshot.warnings, ...failed] }
  }
  // The primary forge's failure keeps today's meaning; else the first one's.
  const reported = reads[0].outcome === 'failed' ? reads[0] : connected[0]
  const error = reported === undefined
    ? { code: 'no-sources', message: 'no forge is connected' }
    : reported.error
  const shown = reads.map((read) => ({ ...read, result: read.outage === undefined ? read.result : read.outage }))
  if (!shown.some((read) => read.result !== null)) return failedSnapshot(reported || reads[0], reads, settings, error, now)
  const snapshot = assemble(shown, settings, { now, startedAt, live: false })
  return {
    ...snapshot,
    status: 'stale',
    warnings: [...snapshot.warnings, { code: error.code, message: `refresh failed, showing the previous snapshot: ${error.message}` }],
    meta: { ...snapshot.meta, lastError: { code: error.code, message: error.message } },
  }
}

/** The forge's name in messages: its `label`, else its ID. */
function forgeLabel(adapter) {
  return adapter.label || adapter.id
}

/** `meta.forges`: each forge's outcome, account, cache time, quota and error. */
function forgesMeta(reads) {
  return Object.fromEntries(reads.map((read) => [read.adapter.id, {
    label: forgeLabel(read.adapter),
    outcome: read.outcome,
    user: read.result === null ? null : read.result.viewer,
    readAt: read.result === null || read.at === null ? null : new Date(read.at).toISOString(),
    ttlMs: read.adapter.cacheTtlMs(),
    rateLimit: read.result === null ? null : read.result.meta.rateLimit,
    error: read.error,
  }]))
}

/**
 * The snapshot fields of the reads that have rows. `generatedAt` is the oldest
 * read among the forges shown live (every shown forge when `live` is false).
 */
function assemble(reads, settings, { now, startedAt, live }) {
  const shown = reads.filter((read) => read.result !== null)
  const classified = classifyForges(
    shown.map((read) => ({ forge: read.adapter.id, facts: read.result.facts, me: read.result.me })),
    { includeBotReviews: settings.includeBotReviews, requireGreenChecks: settings.requireGreenChecks },
    now,
  )
  // A section a forge's adapter cannot fill stays empty of that forge's rows.
  const capable = new Map(shown.map((read) => [read.adapter.id, new Set(read.adapter.capabilities.sections)]))
  const sections = Object.fromEntries(Object.entries(classified).map(([id, items]) =>
    [id, items.filter((item) => capable.get(item.forge).has(id))]))
  const counts = {}
  let total = 0
  for (const id of Object.keys(sections)) {
    counts[id] = sections[id].length
    total += sections[id].length
  }
  counts.total = total
  const fresh = shown.filter((read) => !live || read.outcome !== 'failed').map((read) => read.at)
  const primary = reads[0]
  const primaryResult = primary.result
  const orgs = primaryResult === null ? primary.adapter.settingsSummary().orgs : primaryResult.orgs
  const tagged = (list, read) => list.map((entry) => ({ ...entry, forge: read.adapter.id }))
  return {
    ok: true,
    generatedAt: new Date(fresh.length > 0 ? Math.min(...fresh) : now).toISOString(),
    sources: shown.flatMap((read) => tagged(read.result.sources, read)),
    orgs,
    org: primaryResult !== null && orgs.length > 0 ? orgs[0] : '',
    user: primaryResult === null ? null : primaryResult.viewer,
    settings: snapshotSettings(primary.adapter, settings),
    counts,
    sections: Object.keys(sections).map((id) => ({ id, items: sections[id] })),
    warnings: shown.flatMap((read) => tagged(read.result.warnings, read)),
    meta: {
      ...(primaryResult === null ? { calls: [], rateLimit: null } : primaryResult.meta),
      durationMs: now - startedAt,
      forges: forgesMeta(reads),
    },
  }
}

/**
 * The snapshot of a build that failed with nothing to fall back on. `code`
 * is the failure's code (a `ForgeError` reason, or `internal`); `error.code`
 * puts the reporting adapter's `errorPrefix` (by default its ID) before it.
 */
function failedSnapshot(reported, reads, settings, { code, message }, now) {
  const summary = snapshotSettings(reads[0].adapter, settings)
  return {
    ok: false,
    status: 'error',
    generatedAt: new Date(now).toISOString(),
    sources: [],
    orgs: summary.orgs,
    org: '',
    user: null,
    counts: { ...Object.fromEntries(SECTION_IDS.map((id) => [id, 0])), total: 0 },
    sections: SECTION_IDS.map((id) => ({ id, items: [] })),
    warnings: [],
    error: { code: `${reported.adapter.errorPrefix || reported.adapter.id}-${code}`, message },
    settings: summary,
    meta: { durationMs: 0, rateLimit: null, forges: forgesMeta(reads) },
  }
}
