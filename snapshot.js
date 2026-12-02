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
 * One forge's part of a build.
 * @typedef {object} ForgeRead
 * @property {import('./forges/contract.js').ForgeAdapter} adapter
 * @property {'skipped' | 'complete' | 'incomplete' | 'failed'} outcome
 * @property {import('./forges/contract.js').ForgeResult | null} result  the rows to show: this
 *   read, or for a failed forge its last good read for the same account and settings
 * @property {import('./forges/contract.js').ForgeResult | null} [handover]  a failed forge's
 *   last good read from before a save changed its settings but not its account or
 *   sources (its row inputs): shown only when every connected forge failed, and only
 *   without a `result`
 * @property {boolean} [everRead]  a failed forge's: whether any read of it ever returned,
 *   also for other settings
 * @property {number | null} at  when `result` (else `handover`) was read, in milliseconds
 * @property {{ code: string, message: string, retryAt?: string | null, setUp?: false } | null} error
 *   why the read failed; `code` is the `ForgeError` reason, or `internal`;
 *   `setUp: false` when the forge is not set up on this machine
 */

/**
 * The snapshot of one build over `reads`, one per configured forge. The first
 * read is the primary forge's (GitHub's), unless that forge is not connected
 * and another is (`primaryRead`): the top-level `user`, `orgs`, `settings`,
 * `error` and `meta.calls`/`meta.rateLimit` are its, and `meta.forges[id]`
 * reports every forge.
 *
 * The status: `ok` when every connected forge is complete; `partial` when one
 * is incomplete, or failed while another has rows; on a full outage (every
 * connected forge failed) `stale` with the rows of the last good reads, else
 * `error`. A forge that is not set up is not connected while another forge
 * is (`connectedReads`).
 * @param {ForgeRead[]} all
 * @param {{ now: number, startedAt: number }} times
 */
export function composeSnapshot(all, settings, { now, startedAt }) {
  const reads = connectedReads(all)
  const connected = reads.filter((read) => read.outcome !== 'skipped')
  const outage = connected.every((read) => read.outcome === 'failed')
  if (!outage) {
    // `code` is the failure's reason; `kind` marks the failed refresh for the panel's text.
    const failed = connected.filter((read) => read.outcome === 'failed').map((read) => ({
      code: read.error.code,
      kind: 'refresh-failed',
      message: `${forgeLabel(read.adapter)}: refresh failed${read.result === null ? '' : ', showing its previous rows'}: ${read.error.message}`,
      forge: read.adapter.id,
      params: { kept: read.result !== null, detail: read.error.message },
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
  const shown = reads.map((read) => ({ ...read, result: read.result || read.handover || null }))
  if (!shown.some((read) => read.result !== null)) return failedSnapshot(reported || reads[0], reads, settings, error, now)
  const snapshot = assemble(shown, settings, { now, startedAt, live: false })
  return {
    ...snapshot,
    status: 'stale',
    warnings: [...snapshot.warnings, { code: error.code, message: `refresh failed, showing the previous snapshot: ${error.message}` }],
    meta: { ...snapshot.meta, lastError: { code: error.code, message: error.message } },
  }
}

/**
 * `reads`, with a forge that is not set up counted as not connected
 * (`skipped`, its `error` kept to say why) while another forge is connected:
 * someone who uses only GitCode is not warned on every refresh that GitHub
 * can't be read, as someone who uses only GitHub hears nothing of GitCode.
 * Not set up means a read whose failure the adapter marked so
 * (`error.setUp === false`: GitHub's `gh` is missing, or nobody is signed in
 * to it) for a forge no read ever returned for (`everRead`): one that was
 * read and then lost its login stays failed, also after a save changed its
 * sources, so it never vanishes without a warning. Every other failure, a
 * rejected credential among them, is a failure. With no other
 * forge connected the failure stays the snapshot's error, which is where the
 * panel offers to sign in.
 * @param {ForgeRead[]} reads
 * @returns {ForgeRead[]}
 */
function connectedReads(reads) {
  const unset = (read) => read.outcome === 'failed' && !read.everRead && read.error.setUp === false
  if (!reads.some((read) => read.outcome !== 'skipped' && !unset(read))) return reads
  return reads.map((read) => (unset(read) ? { ...read, outcome: 'skipped' } : read))
}

/**
 * The read whose account, organizations, settings summary and quota are the
 * snapshot's top-level ones: the first forge's (GitHub's), or the first
 * connected forge's when that one is not connected (GitCode alone).
 */
const primaryRead = (reads) => (reads[0].outcome === 'skipped' && reads.find((read) => read.outcome !== 'skipped')) || reads[0]

/** The forge's name in messages: its `label`, else its ID. */
export function forgeLabel(adapter) {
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

/** `value` as a `URL` when it is an http(s) link, else null. */
function webUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

/**
 * Whether `item` may be a row: its `url` is the link the panel opens, so a
 * row of any forge whose link is in another scheme (`javascript:`, `data:`)
 * is left out; a self-hosted forge may serve plain http. A row that has no
 * link stays.
 */
const linkable = (item) => typeof item.url !== 'string' || webUrl(item.url) !== null

/**
 * `item`, with `unsupportedHost` when its link is on a web host its forge's
 * launch module parses no link of (a self-hosted GitCode's, `GC_HOST`): that
 * host, with its port unless it is the scheme's default (`URL.host`), so the
 * panel disables the row's launch and says why. The launch
 * route refuses such a row by the same `parseUrl`. A link the forge refuses
 * on one of its own hosts is not marked: its host is not the reason.
 */
function withLaunchHost(item, adapter) {
  if (typeof item.url !== 'string' || adapter.parseUrl(item.url) !== null) return item
  const url = webUrl(item.url)
  if (url === null) return item
  // Whether the forge parses a plain repository link on that host.
  const ownHost = adapter.parseUrl(`${url.protocol}//${url.host}/owner/repo`) !== null
  return ownHost ? item : { ...item, unsupportedHost: url.host }
}

/**
 * The snapshot fields of the reads that have rows. `generatedAt` is the oldest
 * read among the forges shown live (every shown forge when `live` is false).
 */
function assemble(reads, settings, { now, startedAt, live }) {
  const shown = reads.filter((read) => read.result !== null)
  const classified = classifyForges(
    shown.map((read) => ({ forge: read.adapter.id, facts: read.result.facts, me: read.result.me, people: read.result.people })),
    { includeBotReviews: settings.includeBotReviews, requireGreenChecks: settings.requireGreenChecks },
    now,
  )
  // A section a forge's adapter cannot fill stays empty of that forge's rows,
  // and a row whose link is no web link is no row (`linkable`).
  const capable = new Map(shown.map((read) => [read.adapter.id, new Set(read.adapter.capabilities.sections)]))
  const adapters = new Map(shown.map((read) => [read.adapter.id, read.adapter]))
  const sections = Object.fromEntries(Object.entries(classified).map(([id, items]) =>
    [id, items.filter((item) => capable.get(item.forge).has(id) && linkable(item)).map((item) => withLaunchHost(item, adapters.get(item.forge)))]))
  const counts = {}
  let total = 0
  for (const id of Object.keys(sections)) {
    counts[id] = sections[id].length
    total += sections[id].length
  }
  counts.total = total
  const fresh = shown.filter((read) => !live || read.outcome !== 'failed').map((read) => read.at)
  const primary = primaryRead(reads)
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
  const summary = snapshotSettings(primaryRead(reads).adapter, settings)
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
