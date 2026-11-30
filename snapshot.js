/**
 * Triage Desk — the shared snapshot layer: runs a forge adapter, classifies
 * its facts, and wraps the sections in the snapshot contract the Client half
 * and the `triage_desk` tool read. Nothing here knows how a forge is read;
 * that is the adapter's (`forges/contract.js`).
 */

import { classify, SECTION_IDS } from './classify.js'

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
 * Build a snapshot from one read of `adapter`. A `ForgeError` from the read
 * propagates; failures the adapter could work around are its warnings.
 * `signal` cancels the read; `clock` gives the time.
 */
export async function buildSnapshot(adapter, settings, { signal, clock }) {
  const startedAt = clock.now()
  const result = await adapter.fetch({ signal })
  const now = clock.now()
  const classified = classify(result.facts, {
    me: new Set(result.me),
    includeBotReviews: settings.includeBotReviews,
    requireGreenChecks: settings.requireGreenChecks,
  }, now)
  // A section the adapter cannot fill stays empty.
  const capable = new Set(adapter.capabilities.sections)
  const sections = Object.fromEntries(Object.entries(classified).map(([id, items]) => [id, capable.has(id) ? items : []]))
  const counts = {}
  let total = 0
  for (const id of Object.keys(sections)) {
    counts[id] = sections[id].length
    total += sections[id].length
  }
  counts.total = total
  // Coverage limits are informational: only data that failed to load makes
  // the snapshot partial.
  const status = result.warnings.some((warning) => warning.kind !== 'limit') ? 'partial' : 'ok'
  return {
    ok: true,
    status,
    generatedAt: new Date(now).toISOString(),
    sources: result.sources,
    orgs: result.orgs,
    org: result.orgs.length > 0 ? result.orgs[0] : '',
    user: result.viewer,
    settings: snapshotSettings(adapter, settings),
    counts,
    sections: Object.keys(sections).map((id) => ({ id, items: sections[id] })),
    warnings: result.warnings,
    meta: { ...result.meta, durationMs: now - startedAt },
  }
}

/**
 * The snapshot of a build that failed with nothing to fall back on. `code`
 * is the failure's code (a `ForgeError` reason, or `internal`); `error.code`
 * puts the adapter's `errorPrefix` (by default its ID) before it.
 */
export function failedSnapshot(adapter, settings, { code, message }, clock) {
  const reported = snapshotSettings(adapter, settings)
  return {
    ok: false,
    status: 'error',
    generatedAt: new Date(clock.now()).toISOString(),
    sources: [],
    orgs: reported.orgs,
    org: '',
    user: null,
    counts: { ...Object.fromEntries(SECTION_IDS.map((id) => [id, 0])), total: 0 },
    sections: SECTION_IDS.map((id) => ({ id, items: [] })),
    warnings: [],
    error: { code: `${adapter.errorPrefix || adapter.id}-${code}`, message },
    settings: reported,
    meta: { durationMs: 0, rateLimit: null },
  }
}

