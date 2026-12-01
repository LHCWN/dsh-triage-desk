/**
 * Triage Desk — one GitCode read: the viewer, the pull requests that ask for
 * the viewer's review, the viewer's own open pull requests, and per pull
 * request the reads its sections need.
 *
 * Request plan (about 1.4 s a request, #70):
 * 1. `GET /user`, the viewer;
 * 2. `GET /user/pulls` for each scope (the two review scopes and
 *    `created_by_me`), newest first, at most `MAX_PAGES` pages of `PAGE_SIZE`
 *    (`MAX_FILTERED_PAGES` while a filter is set); review requests are merged
 *    by pull request. `/user` and each scope's first page go out together,
 *    then the further pages `total_page` announces, `CONCURRENCY` at a time;
 * 3. the organization filter and the personal toggle, then the `MAX_PULLS`
 *    cap, once for review requests and once for the viewer's pull requests
 *    (`/user/pulls` has no organization parameter, so each cap counts only
 *    pull requests that pass the filter);
 * 4. `CONCURRENCY` at a time: `GET /repos/{owner}/{repo}/pulls/{n}` for each
 *    review request (list rows leave the roles empty, #70), then for each of
 *    the viewer's pull requests its detail (the merge gates: list rows lack
 *    `mergeable_state`, and their `mergeable` can be stale, #70), its
 *    pipeline runs (`/api/v8/…/actions/runs?pull_request_id=N`) and, unless
 *    its `updated_at` and comment count (`notes`) are unchanged since the
 *    last read, its comments, newest first, until the newest one from a person.
 * No repository is enumerated.
 *
 * Gates and CI are read on every refresh: a pipeline can finish, and a
 * conflict appear, without `updated_at` changing (#70). The viewer's pull
 * requests checked longest ago go first, so a refresh the budget or the
 * deadline cuts short checks the rest next time; one left unchecked keeps
 * its last state, which never counts as ready to merge.
 */

import { ForgeError } from '../contract.js'
import { checksOf, commentFact, pullFact, pullRepo } from './facts.js'

/**
 * The scopes of `/user/pulls`. Review scopes carry the role each implies for
 * the viewer, from the API documentation; which roles each really returns,
 * and whether a request the viewer accepted stays listed, are to be
 * confirmed from real use (#84): the detail read decides whenever it names
 * the viewer. `created_by_me` lists the viewer's own pull requests.
 */
const SCOPES = Object.freeze([
  { scope: 'need_my_review', role: 'assignee', list: 'reviewRequested' },
  { scope: 'need_my_approve', role: 'approver', list: 'reviewRequested' },
  { scope: 'created_by_me', role: null, list: 'authored' },
])
/** The most pull requests of each list one read shows (after the filter). */
export const MAX_PULLS = 50
/** Requests in flight at once: about 4 keep a typical refresh inside the 45 s read deadline and the 200-a-minute budget. */
export const CONCURRENCY = 4
const PAGE_SIZE = 50
const MAX_PAGES = 4
/**
 * With organizations selected or personal repositories off, the filter can
 * drop most rows, so more pages are followed before it: a selected
 * organization's few requests stay found behind hundreds of newer ones.
 */
const MAX_FILTERED_PAGES = 10
/** Comments are read newest first, this many a page, until the newest one from a person. */
const COMMENT_PAGE_SIZE = 20
const MAX_COMMENT_PAGES = 3
/** Pipeline runs of one pull request, this many a page. */
const RUN_PAGE_SIZE = 50
const MAX_RUN_PAGES = 2

const limitWarning = (code, params, message) => ({ code, message, kind: 'limit', source: null, params })
const lower = (value) => value.toLowerCase()
/**
 * The slash commands GitCode's CI and review bots act on (`/lgtm`,
 * `/approve`, `/compile`, #70). A comment made only of these, from anyone,
 * is an instruction to a bot: neither feedback nor a reply.
 */
const BOT_COMMANDS = new Set(['lgtm', 'approve', 'retest', 'recheck', 'rebuild', 'compile', 'check', 'test', 'build', 'rerun', 'cancel',
  'hold', 'unhold', 'assign', 'unassign', 'cc', 'uncc', 'label', 'unlabel', 'kind', 'priority', 'close', 'reopen', 'cla', 'ok-to-test', 'cherry-pick'])
const commandsOnly = (body) => typeof body === 'string' && body.trim() !== '' &&
  body.split(/\r?\n/).every((line) => {
    const command = /^\/([\w-]+)(?:\s|$)/.exec(line.trim())
    return line.trim() === '' || (command !== null && BOT_COMMANDS.has(command[1].toLowerCase()))
  })

/** Whether `error` ends the read's requests: a 429 or the request budget. */
const stopsRequests = (error) => error instanceof ForgeError && error.code === 'rate-limit'

/** The warning for a failure after something was read; a 429 or the budget names its retry time. */
function failureWarning(error, what) {
  if (stopsRequests(error)) {
    return { code: error.reason === 'budget' ? 'scan-budget' : 'rate-limit', message: `${what}: ${error.message}`, source: null, params: { retryAt: error.retryAt } }
  }
  return { code: 'request-failed', message: `${what}: ${error instanceof Error ? error.message : String(error)}`, source: null }
}

/** Whether `login` is one of the viewer's logins `me`; GitCode logins compare without case. */
const isViewer = (me, login) => me.some((each) => lower(each) === lower(login))

/** Whether `answer` is the last page of `size` rows a list has: a short page, or `total_page` reached. */
function lastPage(answer, page, size) {
  const rows = Array.isArray(answer.body) ? answer.body : answer.body.workflow_runs
  const pages = Number(answer.headers.total_page)
  return !Array.isArray(rows) || rows.length < size || (Number.isFinite(pages) && page >= pages)
}

/**
 * Which source a repository belongs to: the viewer's own namespace is the
 * personal source, any other top-level namespace an organization source.
 */
function sourceOf(slug, me) {
  const top = slug.split('/')[0]
  return isViewer(me, top) ? { kind: 'user', login: me[0], label: me[0] } : { kind: 'org', login: top, label: top }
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
 * What one adapter keeps between reads of the viewer's pull requests, by
 * fact ID: the last detail read (without its description) and checks
 * (`checked`, with `at` the read that last read both), and the comments with the `updated_at` and `notes` they
 * were read at. Only entries of pull requests still listed are kept.
 */
export function createScanCache() {
  return { reads: 0, checked: new Map(), comments: new Map() }
}

/** The head commit of a detail read, or null. */
const headOf = (detail) => (detail && detail.head && typeof detail.head.sha === 'string' ? detail.head.sha : null)

/** The repository API path of a pull request; a nested owner is one `%2F`-encoded segment. */
const repoPath = (repo) => `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`

/**
 * Reads GitCode for `settings` (the normalized `forges.gitcode` block)
 * through `client` (`createGitcodeClient`). Throws a `ForgeError` when the
 * viewer or every first list page cannot be read; later failures become
 * warnings and keep what was read. An aborted `signal` starts no further
 * request. `cache` (`createScanCache`) carries comments and the last gate
 * check between reads.
 * @returns {Promise<import('../contract.js').ForgeResult>}
 */
export async function scanGitcode({ settings, client, signal, cache = createScanCache() }) {
  const warnings = []
  const aborted = () => signal !== undefined && signal.aborted
  const read = (cache.reads += 1)
  const maxPages = settings.orgs.length > 0 || !settings.includePersonal ? MAX_FILTERED_PAGES : MAX_PAGES
  const listPage = (scope, page) =>
    client.get('/user/pulls', { state: 'open', sort: 'updated', direction: 'desc', scope, per_page: PAGE_SIZE, page })
  // The viewer and the first page of each scope at once: none needs another's answer.
  const [userRead, ...firstPages] = await Promise.allSettled([client.get('/user'), ...SCOPES.map(({ scope }) => listPage(scope, 1))])
  if (userRead.status === 'rejected') throw userRead.reason
  const user = userRead.value.body
  if (typeof user.login !== 'string' || user.login === '') {
    throw new ForgeError('server', 'GitCode answered /user without a login', { reason: 'bad-response' })
  }
  if (firstPages.every((page) => page.status === 'rejected')) throw firstPages[0].reason
  const viewer = { login: user.login, name: typeof user.name === 'string' && user.name !== '' ? user.name : null, avatarUrl: null }
  const me = Array.from(new Set([user.login, ...settings.meLogins]))

  // Every listed pull request, merged across scopes by its link.
  const listed = new Map()
  let stopped = false
  const listFailed = (error, scope) => {
    warnings.push(failureWarning(error, `GitCode pull requests (${scope})`))
    if (stopsRequests(error)) stopped = true
  }
  const addRows = (answer, { role }) => {
    for (const row of Array.isArray(answer.body) ? answer.body : []) {
      // A row without `state` counts as open, as a detail read does (#84: the row shape is unconfirmed).
      if (row === null || typeof row !== 'object' || (row.state !== undefined && row.state !== 'open')) continue
      const entry = listed.get(row.html_url) || { row, roles: [], mine: false }
      if (role === null) entry.mine = true
      else if (!entry.roles.includes(role)) entry.roles.push(role)
      listed.set(row.html_url, entry)
    }
  }
  const full = (answer) => Array.isArray(answer.body) && answer.body.length >= PAGE_SIZE
  const truncated = ({ scope, list }, headers) => {
    const total = Number(headers.total_count)
    warnings.push(limitWarning('prs-truncated', { list, read: maxPages * PAGE_SIZE, total: Number.isFinite(total) && total > 0 ? total : null },
      `GitCode ${scope}: only the ${maxPages * PAGE_SIZE} most recently updated pull requests were listed`))
  }
  // The further pages `total_page` announces; without it, up to the bound,
  // and a full last page then means pull requests were left unread.
  const morePages = []
  const unannounced = new Set()
  SCOPES.forEach((scope, index) => {
    const first = firstPages[index]
    if (first.status === 'rejected') return listFailed(first.reason, scope.scope)
    addRows(first.value, scope)
    const pages = Number(first.value.headers.total_page)
    const known = Number.isFinite(pages) && pages > 0
    const last = known ? Math.min(pages, maxPages) : full(first.value) ? maxPages : 1
    for (let page = 2; page <= last; page += 1) morePages.push({ scope, page })
    if (known && pages > maxPages) truncated(scope, first.value.headers)
    if (!known && last === maxPages) unannounced.add(scope)
  })
  // CONCURRENCY at a time, added in page order.
  const pageReads = new Array(morePages.length).fill(null)
  await eachBounded(morePages, CONCURRENCY, () => stopped || aborted(), async ({ scope, page }, index) => {
    try {
      pageReads[index] = await listPage(scope.scope, page)
    } catch (error) {
      if (!stopped && !aborted()) listFailed(error, scope.scope)
    }
  })
  pageReads.forEach((answer, index) => {
    if (answer === null) return
    const { scope, page } = morePages[index]
    addRows(answer, scope)
    if (page === maxPages && unannounced.has(scope) && full(answer)) truncated(scope, answer.headers)
  })

  // The filter first, then each list's cap, so a cap counts only rows that are shown.
  const requests = []
  const mine = []
  for (const entry of listed.values()) {
    const fact = pullFact(entry.row, null, entry.roles, me)
    if (fact === null) continue
    const source = sourceOf(fact.repo, me)
    if (!included(fact.repo, source, settings)) continue
    const candidate = { ...entry, id: fact.id, repo: pullRepo(entry.row), number: fact.number, source, updatedAt: fact.updatedAt || '' }
    if (entry.mine) mine.push(candidate)
    else if (entry.roles.length > 0) requests.push(candidate)
  }
  const capped = (list, name, what) => {
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    if (list.length > MAX_PULLS) {
      warnings.push(limitWarning('prs-truncated', { list: name, read: MAX_PULLS, total: list.length },
        `GitCode: showing the ${MAX_PULLS} most recently updated of ${list.length} ${what}`))
    }
    return list.slice(0, MAX_PULLS)
  }
  const shownRequests = capped(requests, 'reviewRequested', 'review requests')
  const shownMine = capped(mine, 'authored', 'of your pull requests')

  // Per pull request reads, CONCURRENCY at a time: review requests' details,
  // then the viewer's pull requests, those checked longest ago first.
  const gone = new Set()
  let failedReads = 0
  const failed = (error, what) => {
    if (aborted()) return
    if (stopsRequests(error)) {
      if (!stopped) warnings.push(failureWarning(error, 'GitCode pull request reads'))
      stopped = true
      return
    }
    failedReads += 1
    if (failedReads === 1) warnings.push(failureWarning(error, what))
  }
  const readDetail = async (pull) => {
    try {
      const { body } = await client.get(`${repoPath(pull.repo)}/pulls/${pull.number}`)
      // Closed or merged since it was listed.
      if (body.state !== undefined && body.state !== 'open') gone.add(pull.id)
      else pull.detail = body
    } catch (error) {
      if (error instanceof ForgeError && error.reason === 'not-found') gone.add(pull.id)
      else failed(error, `GitCode pull request ${pull.repo.slug}#${pull.number}`)
    }
  }
  // Pages of one list, at most `max` of `size`, until `take(answer)` says it
  // has what it needs; resolves whether the list was read to its end or there.
  const readPages = async (path, query, { size, max, api }, take) => {
    for (let page = 1; page <= max && !aborted(); page += 1) {
      const answer = await client.get(path, { ...query, per_page: size, page }, { api })
      if (take(answer) || lastPage(answer, page, size)) return true
    }
    return false
  }
  // A token that may not read GitCode Actions is told once: no further runs are read this time.
  let runsForbidden = false
  const readRuns = async (pull) => {
    if (runsForbidden) return
    try {
      const runs = []
      const complete = await readPages(`${repoPath(pull.repo)}/actions/runs`, { pull_request_id: pull.number },
        { size: RUN_PAGE_SIZE, max: MAX_RUN_PAGES, api: 'v8' }, ({ body }) => {
          // Not "no runs": an answer of another shape says nothing about CI.
          if (!Array.isArray(body.workflow_runs)) throw new ForgeError('server', 'GitCode answered without workflow_runs', { reason: 'bad-response' })
          runs.push(...body.workflow_runs)
          return false
        })
      // GitCode's run order is not documented, so runs left unread may include the head's.
      if (!aborted()) pull.runs = { runs, complete }
    } catch (error) {
      if (error instanceof ForgeError && error.code === 'forbidden') {
        if (!runsForbidden) warnings.push(failureWarning(error, 'GitCode pipeline runs'))
        runsForbidden = true
        return
      }
      failed(error, `GitCode pipeline runs of ${pull.repo.slug}#${pull.number}`)
    }
  }
  // Newest first until the newest comment from a person: the viewer's own
  // (answered) or someone else's (newer than the viewer's last, so
  // feedback). This mirrors the feedback rule in `classify.js`.
  const readComments = async (pull) => {
    try {
      const comments = []
      const reached = await readPages(`${repoPath(pull.repo)}/pulls/${pull.number}/comments`, { direction: 'desc' },
        { size: COMMENT_PAGE_SIZE, max: MAX_COMMENT_PAGES, api: 'v5' }, ({ body }) => {
          if (!Array.isArray(body)) throw new ForgeError('server', 'GitCode answered comments with something other than a list', { reason: 'bad-response' })
          for (const row of body) {
            const comment = commentFact(row)
            if (comment === null || comment.author === null || commandsOnly(comment.body)) continue
            // Bots are ignored (`classify.js`), unless the viewer named one in `meLogins`.
            if (comment.author.isBot === true && !isViewer(me, comment.author.login)) continue
            comments.push(comment)
            return true
          }
          return false
        })
      if (aborted()) return
      pull.comments = comments
      // `reached`: false when the read stopped at the window with only bots read.
      cache.comments.set(pull.id, { updatedAt: pull.row.updated_at, notes: pull.row.notes, comments, reached })
    } catch (error) {
      failed(error, `GitCode comments of ${pull.repo.slug}#${pull.number}`)
    }
  }
  // Comments are reused while `updated_at` and the comment count are unchanged (the detail read has no `notes`, #70).
  const commentsCurrent = (pull) => {
    const kept = cache.comments.get(pull.id)
    return kept !== undefined && typeof pull.row.notes === 'number' && kept.notes === pull.row.notes && kept.updatedAt === pull.row.updated_at
  }
  const lastChecked = (pull) => (cache.checked.has(pull.id) ? cache.checked.get(pull.id).at : 0)
  // A stable sort: equally old checks keep the newest first.
  const checkOrder = [...shownMine].sort((a, b) => lastChecked(a) - lastChecked(b))
  const work = [
    ...shownRequests.map((pull) => () => readDetail(pull)),
    ...checkOrder.flatMap((pull) => [
      () => readDetail(pull),
      () => readRuns(pull),
      ...(commentsCurrent(pull) ? [] : [() => readComments(pull)]),
    ]),
  ]
  await eachBounded(work, CONCURRENCY, () => stopped || aborted(), (task) => task())

  const facts = []
  for (const pull of shownRequests) {
    if (!gone.has(pull.id)) facts.push({ pull, fact: pullFact(pull.row, pull.detail || null, pull.roles, me) })
  }
  const seen = new Set()
  for (const pull of shownMine) {
    seen.add(pull.id)
    if (gone.has(pull.id)) continue
    const last = cache.checked.get(pull.id)
    const detail = pull.detail || (last ? last.detail : null)
    const head = headOf(detail)
    let checks = null
    let staleChecks = false
    if (pull.detail && pull.runs && head !== null) checks = checksOf(pull.runs.runs, head, pull.runs.complete)
    else if (last && last.checks && headOf(last.detail) === head) {
      checks = last.checks
      staleChecks = true
    }
    // Checked in this read only when both its gates and its CI were read.
    const at = pull.detail && pull.runs ? read : last ? last.at : 0
    // Kept without the description, which can be long and no fact reads.
    if (pull.detail) cache.checked.set(pull.id, { at, detail: { ...pull.detail, body: undefined }, checks })
    const kept = cache.comments.get(pull.id)
    const comments = pull.comments || (kept ? kept.comments : [])
    const stale = { gates: !pull.detail && detail !== null, checks: staleChecks }
    facts.push({ pull, fact: pullFact(pull.row, detail, pull.roles, me, { checks, comments, stale }) })
  }
  // Only a complete listing says a pull request is gone; a failed or cut one keeps the cache.
  const mineListed = SCOPES.every(({ scope }, index) => scope !== 'created_by_me' || firstPages[index].status === 'fulfilled') &&
    morePages.every(({ scope }, index) => scope.scope !== 'created_by_me' || pageReads[index] !== null)
  if (mineListed) for (const map of [cache.checked, cache.comments]) for (const id of map.keys()) if (!seen.has(id)) map.delete(id)
  // Counted over the comments shown, read now or cached, so a cut read stays reported.
  const unreached = shownMine.filter((pull) => !gone.has(pull.id) && cache.comments.has(pull.id) && !cache.comments.get(pull.id).reached).length
  if (unreached > 0) {
    warnings.push(limitWarning('truncated-history', { comments: MAX_COMMENT_PAGES * COMMENT_PAGE_SIZE, pulls: unreached },
      `GitCode: on ${unreached} of your pull requests, only the newest ${MAX_COMMENT_PAGES * COMMENT_PAGE_SIZE} comments were read, all from bots`))
  }

  const bySource = new Map()
  for (const { pull, fact } of facts) {
    const key = `${pull.source.kind}:${pull.source.login}`
    if (!bySource.has(key)) bySource.set(key, { source: pull.source, pulls: [], branches: [], mentions: [], assignedIssues: [], newIssues: [], repos: new Set() })
    const group = bySource.get(key)
    group.pulls.push(fact)
    group.repos.add(fact.repo)
  }
  // The personal source first, then organizations in the order their first pull request came.
  const groups = [...bySource.values()].sort((a, b) => (a.source.kind === 'user' ? -1 : 0) - (b.source.kind === 'user' ? -1 : 0))
  return {
    viewer,
    me,
    orgs: settings.orgs.length > 0 ? [...settings.orgs] : groups.filter((group) => group.source.kind === 'org').map((group) => group.source.login),
    sources: groups.map(({ source, repos }) => ({ ...source, repos: repos.size, large: false })),
    facts: { sources: groups.map(({ repos, ...rest }) => rest) },
    warnings,
    meta: { calls: [{ call: 'requests', count: client.requests }], rateLimit: null },
  }
}
