/**
 * Triage Desk — inbox settings: each forge's settings block and the shared
 * refresh and pull request rules.
 */

import { githubSettings } from './forges/github/settings.js'
import { gitcodeSettings } from './forges/gitcode/settings.js'

/**
 * The forges' settings modules, in order. A new forge adds its
 * `forges/<kind>/settings.js` module here; its block is then read from
 * `forges.<id>` and accepted by a config save.
 * @type {import('./forges/contract.js').ForgeSettings[]}
 */
export const FORGE_SETTINGS = [githubSettings, gitcodeSettings]

/** Poll interval bounds and default, in seconds; Settings advertises the same. */
export const REFRESH_SECONDS = { min: 15, max: 3600, default: 1200 }
/** Cache time bounds, in milliseconds. */
export const TTL_MS = { min: 600_000, max: 3_600_000 }

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** A plain object: not null, not an array. */
export const isBlock = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The saved block of `module`'s forge: the top-level config for GitHub, else `forges.<id>`. */
export function savedBlock(config, module) {
  if (module.topLevel) return config
  const block = isBlock(config.forges) ? config.forges[module.id] : undefined
  return isBlock(block) ? block : {}
}

/**
 * The saved config as the host reads it: `forges.<id>`, each registered
 * forge's block with defaults, plus the shared refresh, cache time and pull
 * request rules. The config itself is never changed.
 */
export function normalizeSettings(config, forgeSettings = FORGE_SETTINGS) {
  const input = isBlock(config) ? config : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  const refreshSeconds = clamp(positive(input.refreshSeconds, REFRESH_SECONDS.default), REFRESH_SECONDS.min, REFRESH_SECONDS.max)
  // A 20-minute default poll should really re-read the forge; keep at least a
  // 10-minute cache floor so a short interval cannot burn the API quota.
  const ttlMs = clamp(positive(input.ttlMs, Math.max(refreshSeconds, 600) * 1000), TTL_MS.min, TTL_MS.max)
  return {
    forges: Object.fromEntries(forgeSettings.map((module) => [module.id, module.normalize(savedBlock(input, module))])),
    refreshSeconds,
    ttlMs,
    requireGreenChecks: input.requireGreenChecks !== false,
    includeBotReviews: input.includeBotReviews === true,
  }
}
