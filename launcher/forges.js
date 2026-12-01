/**
 * Triage Desk launcher — the forges a launch knows (`FORGE_LAUNCH`, each a
 * `ForgeLaunch` from `forges/<kind>/launch.js`), and repository keys: a
 * repository's forge and slug as one string, the shape clone lookups,
 * manual repository paths, the SSH scan and remembered SSH choices use.
 */

import { githubLaunch } from '../forges/github/launch.js'
import { gitcodeLaunch } from '../forges/gitcode/launch.js'

/** The forge whose rows, keys and remotes need no prefix: older data is GitHub's. */
export const GITHUB = 'github'

/**
 * The registered forges, in matching order. A new forge adds its launch
 * module here (see "Adding a forge" in docs/ARCHITECTURE.md).
 * @type {readonly import('../forges/contract.js').ForgeLaunch[]}
 */
export const FORGE_LAUNCH = Object.freeze([githubLaunch, gitcodeLaunch])

/** A forge ID as keys and the remote scan spell it: lower case, so keys compare case-insensitively. */
export const FORGE_ID = /^[a-z0-9][a-z0-9-]*$/

/** The registered launch module of forge `id`, or null. */
export function forgeLaunch(id, forges = FORGE_LAUNCH) {
  return forges.find((forge) => forge.id === id) || null
}

/**
 * The link `url` points at, parsed by the forge that owns it. `forge` names
 * the row's forge when the row comes from the snapshot: only that forge
 * parses it. A bare URL (no `forge`) is parsed by the first forge that
 * recognises it.
 * @returns {import('../forges/contract.js').ForgeLink | null}
 */
export function parseForgeUrl(url, forges = FORGE_LAUNCH, forge = undefined) {
  if (forge !== undefined) return forgeLaunch(forge, forges)?.parseUrl(url) ?? null
  for (const candidate of forges) {
    const link = candidate.parseUrl(url)
    if (link !== null) return link
  }
  return null
}

/** The repository key of `slug` on `forge`: a bare slug for GitHub, else `<forge>:<slug>`. */
export function repoKey(forge, slug) {
  return forge === GITHUB ? slug : forge + ':' + slug
}

/**
 * Whether two repository keys name the same repository: owner and name are
 * case-insensitive, and forge IDs are lower case (`FORGE_ID`), so the whole
 * key compares case-insensitively.
 */
export function sameRepoKey(a, b) {
  return a.toLowerCase() === b.toLowerCase()
}

/** The longest repository key kept: owners may nest, and a prefix adds the forge ID. */
export const MAX_REPO_KEY = 300

/**
 * `{ forge, slug, key }` for a repository key of a registered forge whose
 * slug that forge accepts, else null; `key` is its one spelling (`repoKey`).
 * A bare key is GitHub's, so keys saved before forges keep their meaning.
 * The forge prefix may be typed in any case, and `github:` reads as no prefix.
 */
export function parseRepoKey(key, forges = FORGE_LAUNCH) {
  if (typeof key !== 'string' || key.length > MAX_REPO_KEY) return null
  const colon = key.indexOf(':')
  const forge = colon === -1 ? GITHUB : key.slice(0, colon).toLowerCase()
  if (!FORGE_ID.test(forge)) return null
  const module = forgeLaunch(forge, forges)
  const slug = key.slice(colon + 1)
  if (module === null || module.parseSlug(slug) === null) return null
  return { forge, slug, key: repoKey(forge, slug) }
}
