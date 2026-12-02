/**
 * Triage Desk — GitCode web links. gitcode.com and atomgit.com are one
 * platform: each API host links to its own web host and both serve the same
 * pages (#70). A self-hosted deployment adds its web host (`GC_HOST`).
 */

import { parseSlug } from './slug.js'

/** The public web hosts, which HTTPS clone remotes name too. */
export const WEB_HOSTS = Object.freeze(['gitcode.com', 'www.gitcode.com', 'atomgit.com', 'www.atomgit.com'])
/**
 * The port a link without one is on. A self-hosted `GC_HOST` may name a
 * port (`git.example.com:8443`, or `:80`), which `URL` leaves out of `host`
 * when it is the scheme's default; a link must be on the same port.
 * `normalizeHost` already leaves `:443` out.
 */
const DEFAULT_PORTS = { 'https:': '443', 'http:': '80' }
/** The path segment before a pull request or issue number; GitCode links merge requests, `/pull/` also opens one. */
const ROUTE_KINDS = { merge_requests: 'pull', pull: 'pull', pulls: 'pull', issues: 'issue' }

/**
 * A GitCode link (`https://gitcode.com/<owner…>/<name>[/merge_requests|pull|issues/<n>[/…]]`)
 * as a `ForgeLink`, or null. The owner may have several segments, so the
 * repository ends before the first route segment; without one, the last two
 * segments are not enough to tell a nested owner from a path, and the whole
 * path is the slug. `hosts` adds self-hosted web hosts.
 * @returns {import('../contract.js').ForgeLink | null}
 */
export function parseGitcodeUrl(value, hosts = WEB_HOSTS) {
  if (typeof value !== 'string') return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!hosts.some((host) => host === url.host || host === `${url.hostname}:${url.port || DEFAULT_PORTS[url.protocol]}`)) return null
  let segments
  try {
    segments = url.pathname.split('/').filter((segment) => segment.length > 0).map((segment) => decodeURIComponent(segment))
  } catch {
    // Malformed %-escapes: not a usable link.
    return null
  }
  const route = segments.findIndex((segment, index) => index >= 2 && (Object.hasOwn(ROUTE_KINDS, segment) || segment === '-' || segment === 'tree' || segment === 'blob'))
  const repoSegments = route === -1 ? segments : segments.slice(0, route)
  if (repoSegments.length > 0) repoSegments[repoSegments.length - 1] = repoSegments[repoSegments.length - 1].replace(/\.git$/i, '')
  const repo = parseSlug(repoSegments.join('/'))
  if (repo === null) return null
  const kind = route !== -1 && Object.hasOwn(ROUTE_KINDS, segments[route]) && /^\d+$/.test(segments[route + 1] || '') ? ROUTE_KINDS[segments[route]] : ''
  return { forge: 'gitcode', ...repo, number: kind === '' ? '' : segments[route + 1], kind }
}
