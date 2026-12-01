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
    humanLogins: strings(input.humanLogins),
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

/** A GitHub organization login, as GitHub allows it. */
const ORG_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

/**
 * The GitHub fields of a config save, as they are saved: `orgs` trimmed,
 * blanks and duplicates dropped, at most MAX_ORGS logins GitHub allows;
 * `includePersonal` a boolean. Only the fields present are returned.
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
export function validateGithubSettings(block) {
  const value = {}
  if (block.orgs !== undefined) {
    if (!Array.isArray(block.orgs)) return { ok: false, error: 'orgs must be an array of organization logins' }
    const logins = []
    for (const entry of block.orgs) {
      if (typeof entry !== 'string') return { ok: false, error: 'orgs must be an array of organization logins' }
      const login = entry.trim()
      if (login === '') continue
      if (!ORG_LOGIN.test(login)) return { ok: false, error: `invalid organization login "${login}"` }
      if (!logins.includes(login)) logins.push(login)
    }
    if (logins.length > MAX_ORGS) return { ok: false, error: `at most ${MAX_ORGS} organizations are supported` }
    value.orgs = logins
  }
  if (block.includePersonal !== undefined) {
    if (typeof block.includePersonal !== 'boolean') return { ok: false, error: 'includePersonal must be a boolean' }
    value.includePersonal = block.includePersonal
  }
  return { ok: true, value }
}

/**
 * GitHub's settings module. Its fields stay top-level in the saved config,
 * where they were before forges had blocks; a save may set `orgs` and
 * `includePersonal`, the other fields are edited in the profile.
 * @type {import('../contract.js').ForgeSettings}
 */
export const githubSettings = {
  id: 'github',
  topLevel: true,
  fields: ['orgs', 'includePersonal'],
  normalize: normalizeGithubSettings,
  validate: validateGithubSettings,
  summary: githubSettingsSummary,
}

/**
 * The saved values a GitHub read depends on: its connection fields and the
 * cache time. The host keeps GitHub's cached read across a save that leaves
 * these equal; the shared rules only re-classify it.
 */
export function githubInputs(settings) {
  return structuredClone({ ...settings.forges.github, ttlMs: settings.ttlMs })
}

/**
 * The saved values GitHub's rows depend on: the sources, the logins that
 * count as the viewer and those that are always people. A save that changes only the cache time or how `gh`
 * runs keeps the last good rows for a full outage.
 */
export function githubRowInputs(settings) {
  const { orgs, includePersonal, meLogins, humanLogins, teams } = settings.forges.github
  return structuredClone({ orgs, includePersonal, meLogins, humanLogins, teams })
}
