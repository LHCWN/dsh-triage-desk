/**
 * Triage Desk — GitCode connection settings: which review requests to show.
 * The token is never part of them: it is looked up where the `gc` CLI and the
 * shell keep it (`./credential.js`).
 */

import { SEGMENT } from './slug.js'

/** The most organizations the filter names. `/user/pulls` is one read for all of them. */
export const MAX_ORGS = 20
/** The longest organization path kept. */
const MAX_ORG = 200

const strings = (value) =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim()) : []

/**
 * An organization (namespace) path as GitCode allows it: segments of letters,
 * digits, `_`, `.` and `-` that start with a letter, digit or `_`, joined by
 * `/` for a nested group. GitHub's one-segment pattern would reject
 * `my_group` and `hf_mirrors/Qwen`.
 */
const isOrg = (value) => value.length <= MAX_ORG && value.split('/').every((segment) => SEGMENT.test(segment))

/** GitCode's saved block with defaults; malformed entries are dropped. */
function normalizeGitcodeSettings(block) {
  return {
    orgs: Array.from(new Set(strings(block.orgs).filter(isOrg))).slice(0, MAX_ORGS),
    includePersonal: block.includePersonal !== false,
    meLogins: strings(block.meLogins),
    humanLogins: strings(block.humanLogins),
  }
}

/** GitCode's part of a snapshot's `settings` and of the public config's `forges.gitcode`. */
export function gitcodeSettingsSummary(settings) {
  return { orgs: settings.orgs, includePersonal: settings.includePersonal, sourcesAuto: settings.orgs.length === 0 }
}

/**
 * The fields of a save, as saved: `orgs` trimmed, blanks and duplicates
 * dropped, at most MAX_ORGS names GitCode allows; `includePersonal` a boolean.
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
function validateGitcodeSettings(block) {
  const value = {}
  if (block.orgs !== undefined) {
    if (!Array.isArray(block.orgs) || block.orgs.some((entry) => typeof entry !== 'string')) {
      return { ok: false, error: 'orgs must be an array of organization names' }
    }
    const orgs = []
    for (const entry of block.orgs) {
      const name = entry.trim()
      if (name === '') continue
      if (!isOrg(name)) return { ok: false, error: `invalid organization "${name}"` }
      if (!orgs.includes(name)) orgs.push(name)
    }
    if (orgs.length > MAX_ORGS) return { ok: false, error: `at most ${MAX_ORGS} organizations are supported` }
    value.orgs = orgs
  }
  if (block.includePersonal !== undefined) {
    if (typeof block.includePersonal !== 'boolean') return { ok: false, error: 'includePersonal must be a boolean' }
    value.includePersonal = block.includePersonal
  }
  return { ok: true, value }
}

/**
 * GitCode's settings module, saved under `forges.gitcode`. A save may set
 * `orgs` (empty: every organization) and `includePersonal`; `meLogins`, other
 * logins that count as the viewer, and `humanLogins`, logins that are always
 * people though they read as bots, are edited in the profile.
 * @type {import('../contract.js').ForgeSettings}
 */
export const gitcodeSettings = {
  id: 'gitcode',
  fields: ['orgs', 'includePersonal'],
  normalize: normalizeGitcodeSettings,
  validate: validateGitcodeSettings,
  summary: gitcodeSettingsSummary,
}

/** The saved values a GitCode read depends on: its block and the cache time. */
export function gitcodeInputs(settings) {
  return structuredClone({ ...settings.forges.gitcode, ttlMs: settings.ttlMs })
}

/** The saved values GitCode's rows depend on: the whole block (all of it picks rows). */
export function gitcodeRowInputs(settings) {
  return structuredClone(settings.forges.gitcode)
}
