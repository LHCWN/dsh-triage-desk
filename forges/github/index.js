/**
 * Triage Desk — the GitHub forge adapter (contract in `../contract.js`).
 * It reads GitHub through `gh api graphql` over the injected subprocess
 * transport, and owns everything about how GitHub is read: the query phases,
 * the pull-level ladder and source degradation (`profiles`), the quota gate,
 * and the longer cache time on low quota.
 */

import { SECTION_IDS } from '../../classify.js'
import { TTL_MS } from '../../settings.js'
import { scanGithub } from './scan.js'
import { githubInputs, githubRowInputs, githubSettings, githubSettingsSummary } from './settings.js'
import { parseGithubUrl } from './launch.js'
import { parseSlug } from './slug.js'

// Below this many remaining GraphQL points a result stays fresh longer, so
// refreshes spend less of what is left until the quota resets.
const LOW_QUOTA = 1500
const LOW_QUOTA_MIN_TTL_MS = 900_000
const GITHUB_ID = githubSettings.id

/**
 * GitHub as one of the host's forges (`createSnapshotStore`): its ID, the
 * saved values its read and its rows depend on, and how to make its adapter
 * from the `createGithubAdapter` options. `inputs` are taken now, before a read's
 * `prepare` rewrites `settings.forges.github.ghCommand`.
 */
export function githubForge(options) {
  return {
    id: GITHUB_ID,
    inputs: githubInputs(options.settings),
    rowInputs: githubRowInputs(options.settings),
    create: () => createGithubAdapter(options),
  }
}

/**
 * The GitHub adapter over normalized `settings` (`normalizeSettings`): it
 * reads its block `settings.forges.github` and the shared cache time
 * `settings.ttlMs`. `transport` is
 * `{ spawn }` (the shape of `ctx.subprocess`); `clock` is a `Clock`.
 * `profiles` keeps what reads learned about each source, keyed
 * `kind:login` in lower case; it lives as long as the adapter, so new
 * settings (a new adapter) start every source over. `prepare` runs before
 * each read (the host resolves the `gh` path there).
 * @returns {import('../contract.js').ForgeAdapter}
 */
export function createGithubAdapter({ settings, transport, clock, profiles = new Map(), prepare = async () => {} }) {
  const own = settings.forges[GITHUB_ID]
  let ttlMs = settings.ttlMs
  return {
    id: GITHUB_ID,
    kind: 'github',
    label: 'GitHub',
    // gh holds the login; it is always tried, and a signed-out gh fails the read.
    credential: () => 'gh',
    // A failed snapshot's `error.code` is `gh-<reason>`, such as `gh-unauthenticated`.
    errorPrefix: 'gh',
    capabilities: { sections: SECTION_IDS },
    async fetch({ signal } = {}) {
      await prepare()
      const result = await scanGithub({ settings: own, transport, clock, profiles, signal })
      const remaining = result.meta.rateLimit === null ? null : result.meta.rateLimit.remaining
      ttlMs = typeof remaining === 'number' && remaining < LOW_QUOTA
        ? Math.min(TTL_MS.max, Math.max(settings.ttlMs * 2, LOW_QUOTA_MIN_TTL_MS))
        : settings.ttlMs
      return result
    },
    cacheTtlMs: () => ttlMs,
    parseSlug,
    parseUrl: parseGithubUrl,
    settingsSummary: () => githubSettingsSummary(own),
  }
}
