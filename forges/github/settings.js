/**
 * Triage Desk — GitHub connection settings: which sources to read and how to
 * run `gh`.
 */

import { homedir } from 'node:os'

/** The most organizations one refresh reads. */
export const MAX_ORGS = 10
const GH_TIMEOUT_MS = 30_000

const strings = (value) =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.length > 0) : []

/** The GitHub fields of the saved config, with defaults. */
export function normalizeGithubSettings(input) {
  // Sources: an explicit organization list wins; otherwise up to MAX_ORGS
  // memberships are used.
  const configuredOrgs = Array.isArray(input.orgs)
    ? input.orgs.filter((entry) => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
    : []
  return {
    orgs: Array.from(new Set(configuredOrgs)).slice(0, MAX_ORGS),
    includePersonal: input.includePersonal !== false,
    ghCommand: typeof input.ghCommand === 'string' && input.ghCommand.length > 0 ? input.ghCommand : 'gh',
    cwd: typeof input.cwd === 'string' && input.cwd.length > 0 ? input.cwd : homedir(),
    timeoutMs: Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : GH_TIMEOUT_MS,
    meLogins: strings(input.meLogins),
    teams: strings(input.teams),
  }
}

/** GitHub's part of the `settings` block a snapshot reports. */
export function githubSettingsSummary(settings) {
  return {
    orgs: settings.orgs,
    includePersonal: settings.includePersonal,
    sourcesAuto: settings.orgs.length === 0,
  }
}

/**
 * The saved values a GitHub read depends on: its connection fields and the
 * cache time. The host keeps GitHub's cached read across a save that leaves
 * these equal; the shared rules only re-classify it.
 */
export function githubInputs(settings) {
  const fields = [...Object.keys(normalizeGithubSettings({})), 'ttlMs']
  return structuredClone(Object.fromEntries(fields.map((key) => [key, settings[key]])))
}
