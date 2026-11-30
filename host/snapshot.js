/**
 * Triage Desk — snapshot build wired to the cache: the forge adapter's cache
 * time, a failed build served as the previous snapshot marked `stale` (with
 * `meta.lastError`), and lookups of cached rows by URL.
 */

import { ForgeError, systemClock } from '../forges/contract.js'
import { buildSnapshot, failedSnapshot, snapshotSettings } from '../snapshot.js'
import { createSnapshotCache, shouldCacheSnapshot } from './snapshot-cache.js'

/**
 * `previous` is the store a settings save replaced. Until this store caches
 * its first build, its snapshot is the fallback: a failed build serves it
 * marked `stale` (reporting the saved settings), and row lookups read it.
 */
export function createSnapshotStore({ adapter, settings, log: safeLog, previous, clock = systemClock }) {
  let lastSnapshot = null
  let inherited = previous === undefined ? null : previous.fallbackSnapshot()

  let cache = null

  const build = async () => {
    try {
      const snapshot = await buildSnapshot(adapter, settings, { clock })
      lastSnapshot = snapshot
      return snapshot
    } catch (error) {
      const code = error instanceof ForgeError ? error.reason : 'internal'
      const message = error instanceof Error ? error.message : String(error)
      const previous = fallbackSnapshot()
      if (previous !== null) {
        return {
          ...previous,
          // An inherited snapshot was built for the replaced settings.
          settings: snapshotSettings(adapter, settings),
          status: 'stale',
          warnings: [
            ...(Array.isArray(previous.warnings) ? previous.warnings : []),
            { code, message: `refresh failed, showing the previous snapshot: ${message}` },
          ],
          meta: { ...(previous.meta || {}), lastError: { code, message } },
        }
      }
      safeLog('warn', 'snapshot failed: %s', message)
      return failedSnapshot(adapter, settings, { code, message }, clock)
    }
  }

  cache = createSnapshotCache(build, () => adapter.cacheTtlMs(), shouldCacheSnapshot)

  /** The cached snapshot, else the one inherited from `previous`, else null. */
  const fallbackSnapshot = () => {
    const own = cache === null ? null : cache.peek()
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

  return { cache, lastSnapshot: () => lastSnapshot, fallbackSnapshot, findSnapshotEntry }
}
