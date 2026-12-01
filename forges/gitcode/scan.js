/**
 * Triage Desk — one GitCode read: the viewer, the pull requests that ask for
 * the viewer's review or test (or asked, and changed since the viewer
 * accepted), the viewer's own open pull requests, the issues
 * assigned to the viewer, the viewer's unread mentions, and per pull request
 * the reads its sections need.
 *
 * Request plan (about 1.4 s a request, #70), every request `CONCURRENCY` at a time:
 * 1. `GET /user`, the viewer;
 * 2. the lists, newest first, at most `MAX_PAGES` pages of `PAGE_SIZE`
 *    (`MAX_FILTERED_PAGES` while a filter is set): `GET /user/pulls` for
 *    each scope (the two review scopes and `created_by_me`; review requests
 *    are merged by pull request), `GET /user/issues?filter=assigned&state=open`,
 *    `GET /notifications?type=mention&state=unread` and
 *    `GET /notifications?type=pull_request&state=all`, both since
 *    `MENTION_WINDOW_DAYS` ago. `/user` and each list's first page go first,
 *    and the further pages `total_page` announces join them as soon as that
 *    list's first page is in;
 * 3. the organization filter and the personal toggle, then the cap: `MAX_PULLS`
 *    once for review requests and once for the viewer's pull requests,
 *    `MAX_ITEMS` for assigned issues and for mentions (no list has an
 *    organization parameter, so each cap counts only rows that pass the filter);
 * 4. `CONCURRENCY` at a time: `GET /repos/{owner}/{repo}/pulls/{n}` for each
 *    review request (list rows leave the roles empty, #70), and for the
 *    notified pull requests no list holds (a request to test is in no
 *    scope, #84): each one found to name the viewer before, and at most
 *    `MAX_NOTIFIED` others, newest notification first, but none found to
 *    ask nothing of the viewer since its newest notification; then for each of
 *    the viewer's pull requests its detail (the merge gates: list rows lack
 *    `mergeable_state`, and their `mergeable` can be stale, #70), its
 *    pipeline runs (`/api/v8/…/actions/runs?pull_request_id=N`) and, unless
 *    its `updated_at` and comment count (`notes`) are unchanged since the
 *    last read, its comments with their threads, newest first; last, for
 *    each review request the viewer accepted in every role that names
 *    them, its log (`…/operate_logs`, newest first until the viewer's
 *    newest acceptance) and its comments with their threads, for
 *    re-review (#74); and for each one still pending for the viewer, unless
 *    it is unchanged since the last read (below), at most
 *    `MAX_PENDING_LOGS` a read, its log the same way, and only when that
 *    shows a reset after the viewer's acceptance and a push since it, the
 *    comments (issue 84: a push resets an acceptance).
 * No repository is enumerated.
 *
 * Gates and CI are read on every refresh: a conflict can appear without
 * `updated_at` changing (#70), and whether a finished pipeline changes it
 * isn't known. Comments are not:
 * a comment, and a reply in a thread, change `updated_at` (issue 84, and
 * for a reply `repo-pulls-reply-updated`, issue 97). The viewer's pull
 * requests checked longest ago go first, so a refresh the budget or the
 * deadline cuts short checks the rest next time; one left unchecked keeps
 * its last state, which never counts as ready to merge.
 *
 * The log and comments of an accepted request are read on every refresh as
 * well, although everything they hold (a push, a comment, a reply) changes
 * `updated_at`; accepting does not (issue 84). When they can't be read, the
 * viewer's acceptance counts as unknown, so the request is shown under
 * review rather than lost. What a pending request's log said is kept: one
 * found reset by a push until its `updated_at` moves (a comment, or another
 * push), one found not reset until its head moves, since only a push brings
 * something new to look at. Missing a change there only leaves the row
 * under review.
 */

import { commentsBy, peopleOf } from '../../classify.js'
import { ForgeError } from '../contract.js'
import { checksOf, gitcodeTime, headTime, issueFact, latestIso, logFacts, loginOf, mentionFact, namesViewer, notifiedPull, pullFact, pullRepo, threadComments, utcIso, viewerAccepted, viewerReviewState, viewerRoles } from './facts.js'
import { parseGitcodeUrl } from './links.js'

/**
 * The scopes of `/user/pulls`, each review scope with the role it was
 * measured to list (#84): `need_my_review` the pull requests naming the
 * viewer in `approval_reviewers`, `need_my_approve` those naming them in
 * `assignees`, accepted or not. The role stands in only where the detail
 * read names the viewer nowhere or fails. No scope lists a request to test
 * (`testers`): those come from notifications (`MAX_NOTIFIED`).
 * `assigned_to_me` is not read: it listed a pull request naming the viewer
 * in no role. `created_by_me` lists the viewer's own pull requests.
 */
const SCOPES = Object.freeze([
  { scope: 'need_my_review', role: 'approver', list: 'reviewRequested' },
  { scope: 'need_my_approve', role: 'assignee', list: 'reviewRequested' },
  { scope: 'created_by_me', role: null, list: 'authored' },
])
/** The most pull requests of each list one read shows (after the filter). */
export const MAX_PULLS = 50
/** The most assigned issues, and the most mentions, one read shows (after the filter). */
export const MAX_ITEMS = 50
/**
 * Unread mentions created longer ago than this are not listed. Without a
 * read per item GitCode can't say whether a mentioned item is still open, so
 * the window bounds the list, and a mention left unread for a month is
 * taken as dealt with elsewhere. Pull request notifications use the same
 * window: a request to test is found while its notification is in it.
 */
export const MENTION_WINDOW_DAYS = 30
/**
 * The most notified pull requests not checked before that one read checks
 * with a detail read. GitCode notifies the people a new pull request names
 * in a role (`notifications-pull-request`, #84), but also of other news, and
 * the notification doesn't say which. One found to name the viewer is read
 * on every refresh, outside this cap, like a listed request (at most
 * `MAX_PULLS` of them, newest notification first); one found to
 * ask nothing of them is not read again until a newer notification about
 * it. The others left over wait for the next refresh (`notified-deferred`).
 */
export const MAX_NOTIFIED = 20
/**
 * The most pending review requests whose log one read reads, to see whether
 * a push reset the viewer's acceptance. Each is read once, and again only
 * once it changed, so after the first refresh few are; the rest wait for the
 * next refresh, shown under review meanwhile.
 */
export const MAX_PENDING_LOGS = 20
const DAY = 86_400_000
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
/**
 * A review request the viewer accepted: its log (`operate_logs`, newest
 * first) this many a page, until the viewer's newest acceptance. Its
 * comments, and the viewer's own pull requests' comments, are read with
 * their threads, this many a page. GitCode has no reviews list
 * (#70), so these say what followed the acceptance: a push, logged as "added
 * N commit(s)", or the author's reply. How a person's acceptance and its
 * reset are logged comes from public pull requests (#74) and, for an
 * assignee's acceptance reset by a push, from a sandbox with a helper
 * account (issue 84).
 */
const LOG_PAGE_SIZE = 50
const MAX_LOG_PAGES = 3
const THREAD_PAGE_SIZE = 50
const MAX_THREAD_PAGES = 3
const MAX_THREADS = MAX_THREAD_PAGES * THREAD_PAGE_SIZE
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
/**
 * GitCode's note in a thread when a push changes the line it comments on
 * ("changed this line on [<sha>](…)", `pull-comments-reply`), in the
 * pusher's name: a push, neither feedback nor a reply.
 */
const pushNote = (body) => typeof body === 'string' && /^changed this line on \[[0-9a-f]{7,40}\]\(/.test(body)
/** Whether a comment gives a review command (`/lgtm`, `/approve`): a reviewer's approval in repositories whose bots act on them. */
const reviewCommand = (body) => typeof body === 'string' && /^\s*\/(?:lgtm|approve)(?:\s|$)/im.test(body)

/** Whether `error` ends the read's requests: a 429 or the request budget. */
const stopsRequests = (error) => error instanceof ForgeError && error.code === 'rate-limit'

/**
 * The warning for a failure after something was read; a 429 or the budget
 * names its retry time. `read` says what failed, for the panel's text:
 * `{ read: 'list', list }`, `{ read: 'pulls' }`, `{ read: 'runs' }`, or
 * `{ read: 'pull' | 'log' | 'comments' | 'runs', repo, number }`.
 */
function failureWarning(error, what, read) {
  const detail = error instanceof Error ? error.message : String(error)
  if (stopsRequests(error)) {
    return { code: error.reason === 'budget' ? 'scan-budget' : 'rate-limit', message: `${what}: ${detail}`, source: null, params: { ...read, retryAt: error.retryAt, detail } }
  }
  return { code: 'request-failed', message: `${what}: ${detail}`, source: null, params: { ...read, detail } }
}

/** Whether `login` is one of the viewer's logins `me`; GitCode logins compare without case. */
const isViewer = (me, login) => typeof login === 'string' && me.some((each) => lower(each) === lower(login))

/** The rows of a list answer: a JSON array, `{ total, list }` (notifications) or `{ workflow_runs }` (v8), else null. */
function rowsOf(body) {
  if (Array.isArray(body)) return body
  for (const key of ['list', 'workflow_runs']) if (body !== null && typeof body === 'object' && Array.isArray(body[key])) return body[key]
  return null
}

/** The page count an answer's `total_page` announces, or null: absent, `""`, `0` or unreadable announce nothing. */
function announcedPages(answer) {
  const pages = Number(answer.headers.total_page)
  return Number.isFinite(pages) && pages > 0 ? pages : null
}

/** Whether `answer` is the last page of `size` rows a list has: a short page, or the announced page count reached. */
function lastPage(answer, page, size) {
  const rows = rowsOf(answer.body)
  const pages = announcedPages(answer)
  return !Array.isArray(rows) || rows.length < size || (pages !== null && page >= pages)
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

/**
 * Runs `work` over `items` in order, `limit` at a time, starting no new one
 * once `stop()` says so or one failed (which rejects). Items added by a
 * running one are run too: each one that finishes fills every free place,
 * so added items get the whole `limit`.
 */
function eachBounded(items, limit, stop, work) {
  return new Promise((resolve, reject) => {
    let next = 0
    let running = 0
    let failed = false
    const fill = () => {
      while (!failed && running < limit && next < items.length && !stop()) {
        const index = next
        next += 1
        running += 1
        new Promise((started) => started(work(items[index], index))).then(() => {
          running -= 1
          fill()
        }, (error) => {
          failed = true
          reject(error)
        })
      }
      if (running === 0) resolve()
    }
    fill()
  })
}

/**
 * What one adapter keeps between reads of the viewer's pull requests, by
 * fact ID: the last detail read (without its description) and checks
 * (`checked`, with `at` the read that last read both), and the comments with the `updated_at` and `notes` they
 * were read at. Only entries of pull requests still listed are kept.
 * `notified` keeps, for each notified pull request a detail read checked,
 * whether it names the viewer (`request`) and the newest notification's
 * time it was read for (`at`, the read's time for a notification without
 * one), until that falls out of the window. `pending` keeps, for each
 * review request pending for the viewer whose log was read, the detail's
 * `updated_at`, head and viewer's roles it was read at and what it found (`history`: the log facts
 * and comments after a push reset the viewer's acceptance, else null), while
 * the request is listed.
 */
export function createScanCache() {
  return { reads: 0, checked: new Map(), comments: new Map(), notified: new Map(), pending: new Map() }
}

/** The head commit of a detail read, or null. */
const headOf = (detail) => (detail && detail.head && typeof detail.head.sha === 'string' ? detail.head.sha : null)

/** The repository API path of a pull request; a nested owner is one `%2F`-encoded segment. */
const repoPath = (repo) => `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`

/**
 * The re-review facts of a review request (`pullFact`'s `extra`): for one
 * the viewer accepted, their last action as one review, approving unless
 * they rejected (`viewerReviewState`) (the
 * newest of their acceptance and their comments), the newest push as the
 * head's time (`headTime`), and the comments. When the viewer's acceptance
 * is older than the log pages read, which hold a push, the pull request's
 * creation stands in for it: those pushes followed the acceptance.
 * `unconfirmed` when that could not be read or decided (`readHistory`).
 *
 * For a pending request whose acceptance a push reset (`pull.history` set,
 * `pull.accepted` false), the same facts with `reset`, but only when the
 * push is newer than the viewer's last action: one they commented on since
 * leaves the request open, as GitCode shows it, rather than hidden. Nor does
 * a reset count when it named fewer role lists than the viewer has pending
 * roles: one of those they never accepted, and which one the log doesn't
 * say (`RESET` in `./facts.js`).
 */
function rereviewFacts(pull, viewer, isMe) {
  const undecided = pull.accepted ? { unconfirmed: true } : {}
  if (!pull.history) return undecided
  const { log, comments } = pull.history
  if (!pull.accepted) {
    const lists = new Set(log.resets.filter((reset) => reset.at > log.acceptedAt).map((reset) => reset.list))
    if (lists.size < viewerRoles(pull.detail, isMe).filter((role) => role.endsWith(':pending')).length) return undecided
  }
  const mine = comments.filter((comment) => comment.author !== null && comment.author.login === viewer).map((comment) => comment.at)
  const at = latestIso(acceptanceOf(log, pull.detail), ...mine)
  if (at === null) return undecided
  const headAt = headTime(log, headOf(pull.detail), at)
  if (headAt === undefined || (!pull.accepted && !pushedAfter(headAt, at))) return undecided
  const facts = { reviews: [{ author: { login: viewer, isBot: null }, state: viewerReviewState(pull.detail, isMe), at, commit: null }], headAt, comments }
  return pull.accepted ? facts : { ...facts, reset: true }
}

/**
 * When the viewer accepted, from their log facts (`logFacts`): their newest
 * acceptance, else the pull request's creation, for an accepted request
 * whose acceptance is older than the log pages read, which hold a push.
 */
const acceptanceOf = (log, detail) => log.acceptedAt || utcIso(detail.created_at)
/** Whether a head time (`headTime`) is a push after `at`. */
const pushedAfter = (headAt, at) => typeof headAt === 'string' && typeof at === 'string' && headAt > at

/**
 * Reads GitCode for `settings` (the normalized `forges.gitcode` block)
 * through `client` (`createGitcodeClient`). Throws a `ForgeError` when the
 * viewer or every first pull request list page cannot be read; later
 * failures, and failed issue or mention lists, become warnings and keep what
 * was read. An aborted `signal` starts no further request. `cache`
 * (`createScanCache`) carries comments and the last gate check between
 * reads. `now` (milliseconds since the epoch) starts the mention window;
 * `parseUrl` is the adapter's link parser, which turns a notification's link
 * into its item.
 * @returns {Promise<import('../contract.js').ForgeResult>}
 */
export async function scanGitcode({ settings, client, signal, cache = createScanCache(), now, parseUrl = parseGitcodeUrl }) {
  if (!Number.isFinite(now)) throw new TypeError('scanGitcode needs now, the time in milliseconds the mention window starts from')
  const warnings = []
  const aborted = () => signal !== undefined && signal.aborted
  const read = (cache.reads += 1)
  const filtered = settings.orgs.length > 0 || !settings.includePersonal
  const maxPages = filtered ? MAX_FILTERED_PAGES : MAX_PAGES
  const since = now - MENTION_WINDOW_DAYS * DAY
  // Every listed pull request, merged across scopes by its link; issue and notification rows by list.
  const listed = new Map()
  const items = { assignedIssues: [], mentions: [], notified: [] }
  const addPulls = (role) => (rows) => {
    for (const row of rows) {
      // A row without `state` counts as open, as a detail read does (rows carry it, #84).
      if (row === null || typeof row !== 'object' || (row.state !== undefined && row.state !== 'open')) continue
      const entry = listed.get(row.html_url) || { row, roles: [], mine: false }
      if (role === null) entry.mine = true
      else if (!entry.roles.includes(role)) entry.roles.push(role)
      listed.set(row.html_url, entry)
    }
  }
  // Every list the read pages through: `label` names it in a failure and a
  // truncation, `collect` keeps its rows, `required` lists fail the read when
  // all fail, and an `optional` list a 403 or 404 hides with a warning.
  const lists = [
    ...SCOPES.map((scope) => ({
      ...scope,
      path: '/user/pulls',
      query: { state: 'open', sort: 'updated', direction: 'desc', scope: scope.scope },
      label: `pull requests (${scope.scope})`,
      collect: addPulls(scope.role),
      required: true,
      maxPages,
    })),
    {
      // `state=open` is every issue nobody closed, one in a "done" workflow
      // state included: these rows carry no `issue_state` (issue 94), so
      // that can't be told without a read per issue. `state=progressing`
      // is rejected with a 400 although documented (#70).
      list: 'assignedIssues',
      path: '/user/issues',
      query: { filter: 'assigned', state: 'open', sort: 'updated_at', direction: 'desc' },
      label: 'assigned issues',
      collect: (rows) => items.assignedIssues.push(...rows),
      // Unfiltered, the first page already holds the MAX_ITEMS newest; `total_count` says how many more.
      maxPages: filtered ? maxPages : Math.ceil(MAX_ITEMS / PAGE_SIZE),
    },
    {
      // Unread only (GitCode's default, sent explicitly): unread is unanswered
      // in v1. Reading the list leaves notifications unread (documented), and
      // so does opening the item's page; only opening the mention from
      // GitCode's notification list marks it read (measured, #84). The
      // endpoint is new (2026-11-24), hence optional.
      list: 'mentions',
      path: '/notifications',
      query: { type: 'mention', state: 'unread', since: gitcodeTime(since) },
      label: 'mentions',
      collect: (rows) => items.mentions.push(...rows),
      optional: true,
      maxPages,
    },
    {
      // Read or not: opening a notification doesn't answer a request.
      list: 'notified',
      path: '/notifications',
      query: { type: 'pull_request', state: 'all', since: gitcodeTime(since) },
      label: 'pull request notifications',
      collect: (rows) => items.notified.push(...rows),
      optional: true,
      maxPages,
    },
  ]
  const listPage = (list, page) => client.get(list.path, { ...list.query, per_page: PAGE_SIZE, page })
  const full = (answer) => (rowsOf(answer.body) || []).length >= PAGE_SIZE
  // How far a list is read, from its first page: to the page `total_page`
  // announces, at most `maxPages` (`cut` past that); without it, up to the
  // bound, and a full last page then means rows were left unread (`unannounced`).
  const pagingOf = (list, first) => {
    const pages = announcedPages(first)
    const known = pages !== null
    const last = known ? Math.min(pages, list.maxPages) : full(first) ? list.maxPages : 1
    return { last, cut: known && pages > list.maxPages, unannounced: !known && last === list.maxPages && full(first) }
  }
  const settle = (promise) => promise.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }))
  // The viewer and each list's first page go first: none needs another's
  // answer. A list's further pages join the queue as soon as its first page
  // announces them, so they start while other first pages are out, in the
  // same CONCURRENCY. No list page starts once the read is bound to fail
  // (`doomed`: the viewer or every required list unread), nor a further page
  // once a 429 or the budget stopped requests (`limited`). Answers are taken
  // below in list and page order, so what the read shows doesn't depend on
  // which came back first.
  let userRead = null
  // Each list's first page, with its `paging` once read.
  const firstPages = lists.map(() => null)
  // Per list, its further pages: `answer` once read, else `error` when one
  // failed before requests were stopped (one failing later is not told).
  const pagesOf = lists.map(() => [])
  let requiredLeft = lists.filter((list) => list.required).length
  let doomed = false
  let limited = false
  const readUser = async () => {
    userRead = await settle(client.get('/user').then((answer) => {
      if (typeof answer.body.login !== 'string' || answer.body.login === '') {
        throw new ForgeError('server', 'GitCode answered /user without a login', { reason: 'bad-response' })
      }
      return answer
    }))
    doomed ||= userRead.status === 'rejected'
  }
  const readPage = async (entry) => {
    if (doomed || limited) return
    try {
      entry.answer = await listPage(entry.list, entry.page)
    } catch (error) {
      if (!aborted() && !limited) entry.error = error
      limited ||= stopsRequests(error)
    }
  }
  const readFirst = async (list, index) => {
    if (doomed) return
    const first = (firstPages[index] = await settle(listPage(list, 1)))
    if (first.status === 'rejected') {
      if (list.required) requiredLeft -= 1
      doomed ||= requiredLeft === 0
      limited ||= stopsRequests(first.reason)
      return
    }
    first.paging = pagingOf(list, first.value)
    for (let page = 2; page <= first.paging.last; page += 1) {
      const entry = { list, page, answer: null, error: null }
      pagesOf[index].push(entry)
      queue.push(() => readPage(entry))
    }
  }
  const queue = [readUser, ...lists.map((list, index) => () => readFirst(list, index))]
  await eachBounded(queue, CONCURRENCY, aborted, (read) => read())
  // A read the abort or a failed read kept from starting fails with the abort's reason.
  const unread = (read) => read || { status: 'rejected', reason: signal && signal.reason }
  userRead = unread(userRead)
  if (userRead.status === 'rejected') throw userRead.reason
  const user = userRead.value.body
  firstPages.forEach((page, index) => {
    firstPages[index] = unread(page)
  })
  const requiredFirsts = firstPages.filter((page, index) => lists[index].required)
  if (requiredFirsts.every((page) => page.status === 'rejected')) throw requiredFirsts[0].reason
  const viewer = { login: user.login, name: typeof user.name === 'string' && user.name !== '' ? user.name : null, avatarUrl: null }
  const me = Array.from(new Set([user.login, ...settings.meLogins]))
  // Logins the user says are people (`humanLogins`); the classifier applies them to the facts, this read to the comments it weighs itself.
  const people = peopleOf(settings.humanLogins)

  let stopped = false
  const listFailed = (error, list) => {
    if (list.optional && error instanceof ForgeError && (error.code === 'forbidden' || error.reason === 'not-found')) {
      warnings.push({ code: `${list.list}-unavailable`, message: `GitCode ${list.label} are hidden: ${error.message}`, source: null, params: { list: list.list, detail: error.message } })
    } else warnings.push(failureWarning(error, `GitCode ${list.label}`, { read: 'list', list: list.list, ...(list.scope ? { scope: list.scope } : {}) }))
    if (stopsRequests(error)) stopped = true
  }
  // The total from `total_count`, else from a `{ total, list }` body (notifications).
  const truncated = (list, { headers, body }) => {
    const total = Number(headers.total_count ?? (body && body.total))
    const read = list.maxPages * PAGE_SIZE
    warnings.push(limitWarning('prs-truncated', { list: list.list, read, total: Number.isFinite(total) && total > 0 ? total : null },
      `GitCode ${list.label}: only the ${read} most recently updated were listed`))
  }
  const unannounced = new Set()
  lists.forEach((list, index) => {
    const first = firstPages[index]
    if (first.status === 'rejected') return listFailed(first.reason, list)
    list.collect(rowsOf(first.value.body) || [])
    if (first.paging.cut) truncated(list, first.value)
    if (first.paging.unannounced) unannounced.add(list)
  })
  const morePages = pagesOf.flat()
  for (const { error, list } of morePages) if (error !== null) listFailed(error, list)
  for (const { list, page, answer } of morePages) {
    if (answer === null) continue
    list.collect(rowsOf(answer.body) || [])
    if (page === list.maxPages && unannounced.has(list) && full(answer)) truncated(list, answer)
  }
  // A single-page list without `total_page` that came back full was cut at its first page.
  for (const list of unannounced) if (list.maxPages === 1) truncated(list, firstPages[lists.indexOf(list)].value)

  // The filter first, then each list's cap, so a cap counts only rows that are shown.
  const requests = []
  const mine = []
  for (const entry of listed.values()) {
    const fact = pullFact(entry.row, null, entry.roles, me)
    if (fact === null || !included(fact.repo, sourceOf(fact.repo, me), settings)) continue
    const candidate = { ...entry, id: fact.id, repo: pullRepo(entry.row), number: fact.number, updatedAt: fact.updatedAt }
    if (entry.mine) mine.push(candidate)
    else if (entry.roles.length > 0) requests.push(candidate)
  }
  // By `updatedAt`, newest first; UTC ISO strings order as text, and an unknown time last.
  const newestFirst = (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')
  // GitCode paths compare without case, and a notification's link may spell
  // one otherwise than a row's `full_path`: items match by lower-case ID.
  const key = (fact) => fact.id.toLowerCase()
  // One entry per item, at its newest: a page boundary, or several
  // notifications about one item, list it twice.
  const newestPerItem = (facts) => {
    const byKey = new Map()
    for (const fact of facts) {
      const kept = byKey.get(key(fact))
      if (kept === undefined || newestFirst(fact, kept) < 0) byKey.set(key(fact), fact)
    }
    return [...byKey.values()]
  }
  const capped = (rows, list, what, max = MAX_PULLS) => {
    rows.sort(newestFirst)
    if (rows.length > max) {
      warnings.push(limitWarning('prs-truncated', { list, read: max, total: rows.length },
        `GitCode: showing the ${max} most recently updated of ${rows.length} ${what}`))
    }
    return rows.slice(0, max)
  }
  const shownRequests = capped(requests, 'reviewRequested', 'review requests')
  const shownMine = capped(mine, 'authored', 'of your pull requests')

  // Notified pull requests no list holds, each at its newest notification in
  // the window (kept here too, as for mentions): those known to name the
  // viewer, and up to MAX_NOTIFIED not checked since their newest
  // notification, newest first.
  const windowStart = new Date(since).toISOString()
  for (const [id, entry] of cache.notified) if (entry.at < windowStart) cache.notified.delete(id)
  const listedIds = new Set([...requests, ...mine].map(key))
  const notified = newestPerItem(items.notified.map((entry) => notifiedPull(entry, parseUrl))
    .filter((pull) => pull !== null && (pull.updatedAt === null || pull.updatedAt >= windowStart) &&
      !listedIds.has(key(pull)) && included(pull.repo.slug, sourceOf(pull.repo.slug, me), settings)))
    .map((pull) => ({ ...pull, row: null, roles: [], notified: true }))
  const checkedFor = (pull) => cache.notified.get(key(pull))
  const unchecked = notified.filter((pull) => checkedFor(pull) === undefined || (!checkedFor(pull).request && (pull.updatedAt || '') > checkedFor(pull).at))
    .sort(newestFirst)
  if (unchecked.length > MAX_NOTIFIED) {
    warnings.push(limitWarning('notified-deferred', { read: MAX_NOTIFIED, total: unchecked.length },
      `GitCode: checked the ${MAX_NOTIFIED} newest of ${unchecked.length} notified pull requests; the rest are checked on the next refresh`))
  }
  // Those known to name the viewer have the review requests' cap.
  const knownRequests = capped(notified.filter((pull) => checkedFor(pull) !== undefined && checkedFor(pull).request), 'notified', 'requests found through notifications')
  const shownNotified = [...knownRequests, ...unchecked.slice(0, MAX_NOTIFIED)]

  // Per pull request reads, CONCURRENCY at a time: review requests' details,
  // then the viewer's pull requests, those checked longest ago first.
  const gone = new Set()
  let failedReads = 0
  const failed = (error, what, read) => {
    if (aborted()) return
    if (stopsRequests(error)) {
      if (!stopped) warnings.push(failureWarning(error, 'GitCode pull request reads', { read: 'pulls' }))
      stopped = true
      return
    }
    failedReads += 1
    if (failedReads === 1) warnings.push(failureWarning(error, what, read))
  }
  const of = (read, pull) => ({ read, repo: pull.repo.slug, number: pull.number })
  // A token GitCode says lacks the notes scope (`read_note`) can read no
  // comments or logs in any repository: one warning, and no further such
  // request this time.
  let notesRefused = false
  const namesNotes = (error) => error instanceof ForgeError && error.scopeNamed === true && error.permission === 'read_note'
  const refuseNotes = (error) => {
    if (!notesRefused) {
      warnings.push({ code: 'notes-unavailable', message: `GitCode comments and logs are hidden: ${error.message}; requests you accepted are listed under review`, source: null, params: { detail: error.message } })
    }
    notesRefused = true
  }
  // Any other refused comment read is told once too: no further comments are read this time.
  let commentsForbidden = false
  const commentsBlocked = () => notesRefused || commentsForbidden
  const commentsFailed = (error, what, read) => {
    if (namesNotes(error)) return refuseNotes(error)
    if (!(error instanceof ForgeError && error.code === 'forbidden')) return failed(error, what, read)
    if (!commentsForbidden) warnings.push(failureWarning(error, what, read))
    commentsForbidden = true
  }
  const readDetail = async (pull) => {
    try {
      const { body } = await client.get(`${repoPath(pull.repo)}/pulls/${pull.number}`)
      // Closed or merged since it was listed.
      if (body.state !== undefined && body.state !== 'open') gone.add(pull.id)
      else pull.detail = body
    } catch (error) {
      if (error instanceof ForgeError && error.reason === 'not-found') gone.add(pull.id)
      else failed(error, `GitCode pull request ${pull.repo.slug}#${pull.number}`, of('pull', pull))
    }
  }
  // What followed the viewer's acceptance of a review request: the log
  // until the viewer's newest acceptance, then every comment with its
  // thread. Unread (a failure, the budget, the deadline) or undecided, the
  // request stays `unconfirmed`. A 403 or 404 on the log turns re-review off
  // for that repository in this read: one organization's policy, or a
  // deployment without the endpoint.
  // A pending request (not `accepted`) reads its log the same way, to see
  // whether a reset followed the viewer's newest acceptance: for a request
  // never accepted, to its end (most logs are one page); reset with no push
  // since the acceptance, or with the acceptance older than the pages read,
  // it reads no comments.
  // Resolves true once the request is decided (read, or found to need no
  // more), so the scan cache can keep the answer. A log the repository
  // refused decides a pending request as not reset, and only an accepted one
  // is warned about. One refused for the token's missing notes scope decides
  // nothing, so the next refresh reads it: a scope added since then shows.
  const viewerIs = (login) => isViewer(me, login)
  // Repositories whose log GitCode refused in this read, with its reason.
  const logsUnavailable = new Map()
  const warnedUnavailable = new Set()
  const logUnavailable = (pull) => {
    const slug = pull.repo.slug
    if (!logsUnavailable.has(slug)) return false
    if (pull.accepted && !warnedUnavailable.has(slug)) {
      warnedUnavailable.add(slug)
      const detail = logsUnavailable.get(slug)
      warnings.push({ code: 'rereview-unavailable', message: `GitCode re-review is unavailable for ${slug}: ${detail}; requests you accepted there are listed under review`, source: null, params: { repo: slug, detail } })
    }
    return true
  }
  let cutLogs = 0
  const readHistory = async (pull) => {
    const pending = !pull.accepted
    if (stopped || aborted()) return false
    if (notesRefused) return false
    if (logUnavailable(pull)) return pending
    const what = `${pull.repo.slug}#${pull.number}`
    let log = logFacts([], viewerIs)
    let complete
    try {
      complete = await readPages(`${repoPath(pull.repo)}/pulls/${pull.number}/operate_logs`, {}, { size: LOG_PAGE_SIZE, max: MAX_LOG_PAGES, api: 'v5' }, ({ body }) => {
        if (!Array.isArray(body)) throw new ForgeError('server', 'GitCode answered a log with something other than a list', { reason: 'bad-response' })
        log = logFacts(body, viewerIs, log)
        return log.acceptedAt !== null
      })
    } catch (error) {
      if (namesNotes(error)) {
        refuseNotes(error)
        return false
      }
      if (error instanceof ForgeError && (error.code === 'forbidden' || error.reason === 'not-found')) {
        if (!logsUnavailable.has(pull.repo.slug)) logsUnavailable.set(pull.repo.slug, error.message)
        logUnavailable(pull)
        return pending
      }
      failed(error, `GitCode log of ${what}`, of('log', pull))
      return false
    }
    if (aborted()) return false
    // Pending, and no reset of the viewer since their newest acceptance: open
    // as GitCode says, never accepted or still to accept in another role.
    if (pending && (log.resetAt === null || (log.acceptedAt !== null && log.resetAt <= log.acceptedAt))) return true
    // Pending, reset, and the acceptance older than the pages read: a reset
    // alone doesn't show the viewer accepted, so the request stays open.
    if (pending && log.acceptedAt === null) return true
    // The whole log without an acceptance of the viewer: GitCode logged it in
    // a form not recognised, so when it
    // happened is unknown. Cut before the acceptance and without a push, the
    // log can't say whether a push followed it. Either way the request stays
    // unconfirmed; a cut log is reported as a limit.
    if (log.acceptedAt === null && (complete || log.pushedAt === null)) {
      if (!complete) cutLogs += 1
      return true
    }
    // Reset with no push since the acceptance (a target-branch change): open again, nothing new to look at.
    if (pending && !pushedAfter(headTime(log, headOf(pull.detail), log.acceptedAt), log.acceptedAt)) return true
    if (commentsBlocked()) return false
    try {
      const { rows } = await readThreads(pull)
      if (aborted()) return false
      // A slash command to a bot is no one's reply and no review (`/compile`
      // after a push is not a look at it), unless it is the viewer's `/lgtm` or `/approve`.
      const comments = threadComments(rows, viewerIs, me[0], loginOf(pull.detail.user)).filter((comment) => !commandsOnly(comment.body) ||
        (comment.author !== null && comment.author.login === me[0] && reviewCommand(comment.body)))
      pull.history = { log, comments }
      return true
    } catch (error) {
      commentsFailed(error, `GitCode comments of ${what}`, of('comments', pull))
      return false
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
  // A pull request's comments with their threads (`reply`), newest first,
  // at most `MAX_THREAD_PAGES` pages; resolves the rows and whether they are
  // all of them. A thread sits at its opening comment, and a reply moves
  // neither the thread's `updated_at` nor the pull request's `notes`
  // (`pull-comments-thread-reply`, issue 97), so any thread may hold the
  // newest reply.
  const readThreads = async (pull) => {
    const rows = []
    const complete = await readPages(`${repoPath(pull.repo)}/pulls/${pull.number}/comments`, { direction: 'desc' },
      { size: THREAD_PAGE_SIZE, max: MAX_THREAD_PAGES, api: 'v5' }, ({ body }) => {
        if (!Array.isArray(body)) throw new ForgeError('server', 'GitCode answered comments with something other than a list', { reason: 'bad-response' })
        rows.push(...body)
        return false
      })
    return { rows, complete }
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
        if (!runsForbidden) warnings.push(failureWarning(error, 'GitCode pipeline runs', { read: 'runs' }))
        runsForbidden = true
        return
      }
      failed(error, `GitCode pipeline runs of ${pull.repo.slug}#${pull.number}`, of('runs', pull))
    }
  }
  // Every comment with its thread, kept as the newest from a person: the
  // viewer's own (answered) or someone else's (newer than the viewer's last,
  // so feedback). A reply in any thread counts like a top-level comment.
  const readComments = async (pull) => {
    if (commentsBlocked()) return
    try {
      const { rows, complete } = await readThreads(pull)
      if (aborted()) return
      // Threads flattened, with no author to answer the viewer: their own.
      // The classifier's split drops bots unless the viewer named one in
      // `meLogins` (`threadComments` spells the viewer's logins as `me[0]`)
      // or in `humanLogins`.
      // The viewer's comments come first, so a person's comment in the same
      // second as the viewer's is answered, as the classifier counts a tie.
      const { mine, others } = commentsBy(threadComments(rows, viewerIs, me[0]), new Set([me[0]]), people)
      const newest = [...mine, ...others].filter((comment) => !commandsOnly(comment.body) && !pushNote(comment.body))
        .reduce((kept, comment) => (kept === null || (comment.at || '') > (kept.at || '') ? comment : kept), null)
      const comments = newest === null ? [] : [newest]
      pull.comments = comments
      // `complete`: false when threads were left unread, which may hold a newer reply.
      cache.comments.set(pull.id, { updatedAt: pull.row.updated_at, notes: pull.row.notes, comments, complete })
    } catch (error) {
      commentsFailed(error, `GitCode comments of ${pull.repo.slug}#${pull.number}`, of('comments', pull))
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
  // The history of an accepted request is queued once its detail says so,
  // after every check of the viewer's own pull requests: a read the deadline
  // or the budget cuts short leaves requests under review, not own pull
  // requests unchecked. `eachBounded` picks up work added while it runs.
  // A notified pull request is a request only once its detail names the
  // viewer; one closed, or naming them nowhere, is remembered as no request.
  // A failed read leaves what was known.
  const readAt = new Date(now).toISOString()
  let pendingLogs = 0
  const readRequest = async (pull) => {
    await readDetail(pull)
    if (pull.notified) {
      const request = Boolean(pull.detail) && namesViewer(pull.detail, viewerIs)
      if (pull.detail || gone.has(pull.id)) cache.notified.set(key(pull), { at: pull.updatedAt || readAt, request })
      if (!request) return
      pull.row = pull.detail
    }
    pull.accepted = Boolean(pull.detail) && viewerAccepted(pull.detail, viewerIs)
    if (pull.accepted) {
      cache.pending.delete(pull.id)
      work.push(() => readHistory(pull))
    } else if (pull.detail && namesViewer(pull.detail, viewerIs)) {
      // Pending: whether a push reset the viewer's acceptance. A push or a
      // comment moves `updated_at`, an acceptance doesn't (issue 84), so
      // the viewer's roles are compared too. One found reset is read again
      // once `updated_at` moves; one found not reset only once its head
      // moves, since only a push brings something new to look at. At most
      // `MAX_PENDING_LOGS` are read a refresh, the rest on the next.
      const updatedAt = pull.detail.updated_at
      const head = headOf(pull.detail)
      const roles = viewerRoles(pull.detail, viewerIs).join()
      const kept = cache.pending.get(pull.id)
      const current = kept !== undefined && kept.roles === roles &&
        (kept.history === null && head !== null ? kept.head === head : kept.updatedAt === updatedAt)
      if (current) pull.history = kept.history
      else if (pendingLogs < MAX_PENDING_LOGS) {
        pendingLogs += 1
        work.push(async () => {
          if (await readHistory(pull)) cache.pending.set(pull.id, { updatedAt, head, roles, history: pull.history || null })
        })
      }
    }
  }
  // Notified pull requests go with the review requests, before the viewer's
  // own: a cut read would hide a request to test, while an own pull request
  // left unchecked keeps its last state.
  const work = [
    ...[...shownRequests, ...shownNotified].map((pull) => () => readRequest(pull)),
    ...checkOrder.flatMap((pull) => [
      () => readDetail(pull),
      () => readRuns(pull),
      ...(commentsCurrent(pull) ? [] : [() => readComments(pull)]),
    ]),
  ]
  await eachBounded(work, CONCURRENCY, () => stopped || aborted(), (task) => task())

  const facts = []
  // A notified pull request without a row is no request, or was not read;
  // one whose detail lacks its link or number is skipped.
  for (const pull of [...shownRequests, ...shownNotified]) {
    if (gone.has(pull.id) || pull.row === null) continue
    const fact = pullFact(pull.row, pull.detail || null, pull.roles, me, rereviewFacts(pull, me[0], viewerIs))
    if (fact !== null) facts.push({ pull, fact })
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
  const listedFully = (which) => lists.every((list, index) => list.list !== which || firstPages[index].status === 'fulfilled') &&
    morePages.every(({ list, answer }) => list.list !== which || answer !== null)
  if (listedFully('authored')) for (const map of [cache.checked, cache.comments]) for (const id of map.keys()) if (!seen.has(id)) map.delete(id)
  // A request found through a notification that this read missed is read again when it comes back.
  const requestIds = new Set([...shownRequests, ...shownNotified].map((pull) => pull.id))
  if (listedFully('reviewRequested')) for (const id of cache.pending.keys()) if (!requestIds.has(id)) cache.pending.delete(id)
  if (cutLogs > 0) {
    warnings.push(limitWarning('rereview-log-truncated', { entries: MAX_LOG_PAGES * LOG_PAGE_SIZE, pulls: cutLogs },
      `GitCode: on ${cutLogs} review requests you accepted, the newest ${MAX_LOG_PAGES * LOG_PAGE_SIZE} log entries show neither your acceptance nor a push, so they are listed under review`))
  }
  // Counted over the comments shown, read now or cached, so a cut read stays reported.
  const unreached = shownMine.filter((pull) => !gone.has(pull.id) && cache.comments.has(pull.id) && !cache.comments.get(pull.id).complete).length
  if (unreached > 0) {
    warnings.push(limitWarning('truncated-history', { comments: MAX_THREADS, pulls: unreached },
      `GitCode: on ${unreached} of your pull requests, only the ${MAX_THREADS} most recently started comment threads were read`))
  }

  // Assigned issues and mentions: no further request. A mention's
  // notification has no item number (#70): the link names the item, and a
  // link that is no issue or pull request is skipped. GitCode filters
  // notifications by `state` and `since` itself; one it marks read, or older
  // than the window, is still left out, and one without a time is kept.
  const shownItems = (facts, list, what) =>
    capped(newestPerItem(facts.filter((fact) => fact !== null && included(fact.repo, sourceOf(fact.repo, me), settings))), list, what, MAX_ITEMS)
  const issues = shownItems(items.assignedIssues.map((row) => issueFact(row, parseUrl)), 'assignedIssues', 'assigned issues')
  // A mention of a listed assigned issue adds nothing: the issue's row has its
  // title and labels, which a notification lacks. A mention of a listed pull
  // request takes that pull request's ID, so the classifier shows one row
  // where both would be under Needs your action.
  const issueKeys = new Set(issues.map(key))
  const pullIds = new Map(facts.map(({ fact }) => [key(fact), fact.id]))
  const mentions = shownItems(items.mentions.map((entry) => mentionFact(entry, parseUrl))
    .filter((fact) => fact === null || ((fact.createdAt === null || fact.createdAt >= windowStart) && !issueKeys.has(key(fact))))
    .map((fact) => (fact !== null && pullIds.has(key(fact)) ? { ...fact, id: pullIds.get(key(fact)) } : fact)), 'mentions', 'mentions')

  const bySource = new Map()
  const groupOf = (repo) => {
    const source = sourceOf(repo, me)
    const key = `${source.kind}:${source.login}`
    if (!bySource.has(key)) bySource.set(key, { source, pulls: [], branches: [], mentions: [], assignedIssues: [], newIssues: [], repos: new Set() })
    const group = bySource.get(key)
    group.repos.add(repo)
    return group
  }
  for (const { fact } of facts) groupOf(fact.repo).pulls.push(fact)
  for (const fact of issues) groupOf(fact.repo).assignedIssues.push(fact)
  for (const fact of mentions) groupOf(fact.repo).mentions.push(fact)
  // The personal source first, then organizations in the order their first row came.
  const groups = [...bySource.values()].sort((a, b) => (a.source.kind === 'user' ? -1 : 0) - (b.source.kind === 'user' ? -1 : 0))
  return {
    viewer,
    me,
    people: [...settings.humanLogins],
    orgs: settings.orgs.length > 0 ? [...settings.orgs] : groups.filter((group) => group.source.kind === 'org').map((group) => group.source.login),
    sources: groups.map(({ source, repos }) => ({ ...source, repos: repos.size, large: false })),
    facts: { sources: groups.map(({ repos, ...rest }) => rest) },
    warnings,
    meta: { calls: [{ call: 'requests', count: client.requests }], rateLimit: null },
  }
}
