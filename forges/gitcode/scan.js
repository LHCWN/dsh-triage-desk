/**
 * Triage Desk — one GitCode read: the viewer, the pull requests that ask for
 * the viewer's review, and one detail read per pull request for the request
 * roles and their `accept` flags.
 *
 * Request plan (about 1.4 s a request, #70):
 * 1. `GET /user`, the viewer;
 * 2. `GET /user/pulls` for each review scope, newest first, at most
 *    `MAX_PAGES` pages of `PAGE_SIZE` (`MAX_FILTERED_PAGES` while a filter is
 *    set); the answers are merged by pull request. `/user` and each scope's
 *    first page go out together, then the further pages `total_page`
 *    announces, `DETAIL_CONCURRENCY` at a time;
 * 3. the organization filter and the personal toggle, then the `MAX_PULLS` cap
 *    (`/user/pulls` has no organization parameter, so the cap counts only
 *    pull requests that pass the filter);
 * 4. `GET /repos/{owner}/{repo}/pulls/{n}` for each one left, `DETAIL_CONCURRENCY`
 *    at a time: list rows leave the roles empty (#70).
 * No repository is enumerated.
 */

import { ForgeError } from '../contract.js'
import { pullFact, pullNumber, pullRepo } from './facts.js'

/**
 * The review scopes of `/user/pulls` and the role each implies for the
 * viewer, from the API documentation. Which roles each scope really returns,
 * and whether a request the viewer accepted stays listed, are to be confirmed
 * from real use (#84): the detail read decides whenever it names the viewer.
 */
const REVIEW_SCOPES = Object.freeze([
  { scope: 'need_my_review', role: 'assignee' },
  { scope: 'need_my_approve', role: 'approver' },
])
/** The most pull requests one read shows (after the filter), each costing a detail read. */
export const MAX_PULLS = 50
/** Detail reads in flight at once: about 4 keep 50 reads inside the 45 s read deadline. */
export const DETAIL_CONCURRENCY = 4
const PAGE_SIZE = 50
const MAX_PAGES = 4
/**
 * With organizations selected or personal repositories off, the filter can
 * drop most rows, so more pages are followed before it: a selected
 * organization's few requests stay found behind hundreds of newer ones.
 */
const MAX_FILTERED_PAGES = 10

const limitWarning = (code, params, message) => ({ code, message, kind: 'limit', source: null, params })
const lower = (value) => value.toLowerCase()

/** Whether `error` ends the read's requests: a 429 or the request budget. */
const stopsRequests = (error) => error instanceof ForgeError && error.code === 'rate-limit'

/** The warning for a failure after something was read; a 429 or the budget names its retry time. */
function failureWarning(error, what) {
  if (stopsRequests(error)) {
    return { code: error.reason === 'budget' ? 'scan-budget' : 'rate-limit', message: `${what}: ${error.message}`, source: null, params: { retryAt: error.retryAt } }
  }
  return { code: 'request-failed', message: `${what}: ${error instanceof Error ? error.message : String(error)}`, source: null }
}

/**
 * Which source a repository belongs to: the viewer's own namespace is the
 * personal source, any other top-level namespace an organization source.
 */
function sourceOf(slug, me) {
  const top = slug.split('/')[0]
  const personal = me.some((login) => lower(login) === lower(top))
  return personal ? { kind: 'user', login: me[0], label: me[0] } : { kind: 'org', login: top, label: top }
}

/** Whether the settings show pull requests of `slug`: an organization (or nested group) named, or every one when none is. */
function included(slug, source, settings) {
  if (source.kind === 'user') return settings.includePersonal
  if (settings.orgs.length === 0) return true
  const owner = lower(slug.slice(0, slug.lastIndexOf('/')))
  return settings.orgs.some((org) => owner === lower(org) || owner.startsWith(lower(org) + '/'))
}

/** Runs `work` over `items`, `limit` at a time, starting no new one once `stop()` says so. */
async function eachBounded(items, limit, stop, work) {
  let next = 0
  const lane = async () => {
    while (next < items.length && !stop()) {
      const index = next
      next += 1
      await work(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
}

/**
 * Reads GitCode for `settings` (the normalized `forges.gitcode` block)
 * through `client` (`createGitcodeClient`). Throws a `ForgeError` when the
 * viewer or the first review list cannot be read; later failures become
 * warnings and keep what was read. An aborted `signal` starts no further
 * request.
 * @returns {Promise<import('../contract.js').ForgeResult>}
 */
export async function scanGitcode({ settings, client, signal }) {
  const warnings = []
  const aborted = () => signal !== undefined && signal.aborted
  const maxPages = settings.orgs.length > 0 || !settings.includePersonal ? MAX_FILTERED_PAGES : MAX_PAGES
  const listPage = (scope, page) =>
    client.get('/user/pulls', { state: 'open', sort: 'updated', direction: 'desc', scope, per_page: PAGE_SIZE, page })
  // The viewer and the first page of each scope at once: none needs another's answer.
  const [userRead, ...firstPages] = await Promise.allSettled([client.get('/user'), ...REVIEW_SCOPES.map(({ scope }) => listPage(scope, 1))])
  if (userRead.status === 'rejected') throw userRead.reason
  const user = userRead.value.body
  if (typeof user.login !== 'string' || user.login === '') {
    throw new ForgeError('server', 'GitCode answered /user without a login', { reason: 'bad-response' })
  }
  if (firstPages.every((read) => read.status === 'rejected')) throw firstPages[0].reason
  const viewer = { login: user.login, name: typeof user.name === 'string' && user.name !== '' ? user.name : null, avatarUrl: null }
  const me = Array.from(new Set([user.login, ...settings.meLogins]))

  // Every review request, merged across scopes by its link.
  const listed = new Map()
  let stopped = false
  const failed = (error, scope) => {
    warnings.push(failureWarning(error, `GitCode review requests (${scope})`))
    if (stopsRequests(error)) stopped = true
  }
  const addRows = (answer, role) => {
    for (const row of Array.isArray(answer.body) ? answer.body : []) {
      // A row without `state` counts as open, as a detail read does (#84: the row shape is unconfirmed).
      if (row === null || typeof row !== 'object' || (row.state !== undefined && row.state !== 'open')) continue
      const entry = listed.get(row.html_url) || { row, roles: [] }
      if (!entry.roles.includes(role)) entry.roles.push(role)
      listed.set(row.html_url, entry)
    }
  }
  const full = (answer) => Array.isArray(answer.body) && answer.body.length >= PAGE_SIZE
  const truncated = (scope, headers) => {
    const total = Number(headers.total_count)
    warnings.push(limitWarning('prs-truncated', { list: 'reviewRequested', read: maxPages * PAGE_SIZE, total: Number.isFinite(total) && total > 0 ? total : null },
      `GitCode ${scope}: only the ${maxPages * PAGE_SIZE} most recently updated review requests were listed`))
  }
  // The further pages `total_page` announces; without it, up to the bound,
  // and a full last page then means requests were left unread.
  const morePages = []
  const unannounced = new Set()
  REVIEW_SCOPES.forEach(({ scope, role }, index) => {
    const first = firstPages[index]
    if (first.status === 'rejected') return failed(first.reason, scope)
    addRows(first.value, role)
    const pages = Number(first.value.headers.total_page)
    const known = Number.isFinite(pages) && pages > 0
    const last = known ? Math.min(pages, maxPages) : full(first.value) ? maxPages : 1
    for (let page = 2; page <= last; page += 1) morePages.push({ scope, role, page })
    if (known && pages > maxPages) truncated(scope, first.value.headers)
    if (!known && last === maxPages) unannounced.add(scope)
  })
  // DETAIL_CONCURRENCY at a time, added in page order.
  const reads = new Array(morePages.length).fill(null)
  await eachBounded(morePages, DETAIL_CONCURRENCY, () => stopped || aborted(), async ({ scope, page }, index) => {
    try {
      reads[index] = await listPage(scope, page)
    } catch (error) {
      if (!stopped && !aborted()) failed(error, scope)
    }
  })
  reads.forEach((read, index) => {
    if (read === null) return
    const { scope, role, page } = morePages[index]
    addRows(read, role)
    if (page === maxPages && unannounced.has(scope) && full(read)) truncated(scope, read.headers)
  })

  // The filter first, then the cap, so the cap counts only rows that are shown.
  const candidates = []
  for (const entry of listed.values()) {
    const fact = pullFact(entry.row, null, entry.roles, me)
    if (fact === null) continue
    const source = sourceOf(fact.repo, me)
    if (included(fact.repo, source, settings)) candidates.push({ ...entry, repo: pullRepo(entry.row), source, updatedAt: fact.updatedAt || '' })
  }
  candidates.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  if (candidates.length > MAX_PULLS) {
    warnings.push(limitWarning('prs-truncated', { list: 'reviewRequested', read: MAX_PULLS, total: candidates.length },
      `GitCode: showing the ${MAX_PULLS} most recently updated of ${candidates.length} review requests`))
  }
  const shown = candidates.slice(0, MAX_PULLS)

  // One detail read each; a pull request whose read failed keeps its row.
  const details = new Array(shown.length).fill(null)
  const gone = new Set()
  let failedDetails = 0
  await eachBounded(shown, DETAIL_CONCURRENCY, () => stopped || aborted(), async ({ row, repo }, index) => {
    try {
      // A nested owner is one `%2F`-encoded segment.
      const { body } = await client.get(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls/${pullNumber(row)}`)
      // Closed or merged since it was listed.
      if (body.state !== undefined && body.state !== 'open') gone.add(index)
      else details[index] = body
    } catch (error) {
      if (aborted()) return
      if (error instanceof ForgeError && error.reason === 'not-found') {
        gone.add(index)
        return
      }
      if (stopsRequests(error)) {
        if (!stopped) warnings.push(failureWarning(error, 'GitCode pull request details'))
        stopped = true
        return
      }
      failedDetails += 1
      if (failedDetails === 1) warnings.push(failureWarning(error, `GitCode pull request ${repo.slug}#${pullNumber(row)}`))
    }
  })

  const bySource = new Map()
  shown.forEach((entry, index) => {
    if (gone.has(index)) return
    const fact = pullFact(entry.row, details[index], entry.roles, me)
    const key = `${entry.source.kind}:${entry.source.login}`
    if (!bySource.has(key)) bySource.set(key, { source: entry.source, pulls: [], branches: [], mentions: [], assignedIssues: [], newIssues: [], repos: new Set() })
    const group = bySource.get(key)
    group.pulls.push(fact)
    group.repos.add(fact.repo)
  })
  // The personal source first, then organizations in the order their newest request came.
  const groups = [...bySource.values()].sort((a, b) => (a.source.kind === 'user' ? -1 : 0) - (b.source.kind === 'user' ? -1 : 0))
  return {
    viewer,
    me,
    orgs: settings.orgs.length > 0 ? [...settings.orgs] : groups.filter((group) => group.source.kind === 'org').map((group) => group.source.login),
    sources: groups.map(({ source, repos }) => ({ ...source, repos: repos.size, large: false })),
    facts: { sources: groups.map(({ repos, ...facts }) => facts) },
    warnings,
    meta: { calls: [{ call: 'requests', count: client.requests }], rateLimit: null },
  }
}
