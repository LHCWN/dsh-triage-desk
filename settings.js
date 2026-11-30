/**
 * Triage Desk — inbox settings: the forge connection's fields and the shared
 * refresh and pull request rules.
 */

import { normalizeGithubSettings } from './forges/github/settings.js'

/** Poll interval bounds and default, in seconds; Settings advertises the same. */
export const REFRESH_SECONDS = { min: 15, max: 3600, default: 1200 }

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function normalizeSettings(config) {
  const input = config !== null && typeof config === 'object' ? config : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  const refreshSeconds = clamp(positive(input.refreshSeconds, REFRESH_SECONDS.default), REFRESH_SECONDS.min, REFRESH_SECONDS.max)
  // A 20-minute default poll should really re-read the forge; keep at least a
  // 10-minute cache floor so a short interval cannot burn the API quota.
  const ttlMs = clamp(positive(input.ttlMs, Math.max(refreshSeconds, 600) * 1000), 600_000, 3_600_000)
  const github = normalizeGithubSettings(input)
  return {
    orgs: github.orgs,
    includePersonal: github.includePersonal,
    ghCommand: github.ghCommand,
    cwd: github.cwd,
    refreshSeconds,
    ttlMs,
    timeoutMs: github.timeoutMs,
    requireGreenChecks: input.requireGreenChecks !== false,
    includeBotReviews: input.includeBotReviews === true,
    meLogins: github.meLogins,
    teams: github.teams,
  }
}
