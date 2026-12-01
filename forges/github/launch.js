/**
 * Triage Desk — what the launcher needs from GitHub (the `ForgeLaunch` shape
 * in `../contract.js`): its links, the hosts its clone remotes name, and its
 * built-in prompt texts and tooling note (`./prompts.js`). `gh` keeps its own
 * login, so GitHub gives agents no credential.
 */

import { githubPrompt, githubToolingNote } from './prompts.js'
import { parseSlug } from './slug.js'

// GitHub's web hosts, which its HTTPS clone remotes name too.
const HOSTS = Object.freeze(['github.com', 'www.github.com'])
const ROUTE_KINDS = { pull: 'pull', issues: 'issue' }

/**
 * A GitHub link (`https://github.com/<owner>/<name>[/pull|issues/<n>[/…]]`)
 * as a `ForgeLink`, or null for any other URL.
 * @returns {import('../contract.js').ForgeLink | null}
 */
export function parseGithubUrl(value) {
  if (typeof value !== 'string') return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!HOSTS.includes(url.hostname)) return null
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0)
  if (segments.length < 2) return null
  let repo
  try {
    repo = parseSlug(decodeURIComponent(segments[0]) + '/' + decodeURIComponent(segments[1]).replace(/\.git$/i, ''))
  } catch {
    // Malformed %-escapes: this is not a usable GitHub link.
    return null
  }
  if (repo === null) return null
  // The issue or pull request number, when the link points at one.
  const kind = Object.hasOwn(ROUTE_KINDS, segments[2]) && /^\d+$/.test(segments[3] || '') ? ROUTE_KINDS[segments[2]] : ''
  return { forge: 'github', ...repo, number: kind === '' ? '' : segments[3], kind }
}

/** @type {import('../contract.js').ForgeLaunch} */
export const githubLaunch = Object.freeze({
  id: 'github',
  label: 'GitHub',
  parseUrl: parseGithubUrl,
  parseSlug,
  remoteHosts: Object.freeze({
    any: HOSTS,
    // GitHub's SSH over port 443: https://docs.github.com/en/authentication/troubleshooting-ssh/using-ssh-over-the-https-port
    ssh: Object.freeze(['ssh.github.com']),
  }),
  prompt: githubPrompt,
  toolingNote: githubToolingNote,
})
